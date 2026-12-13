import { execFile } from 'node:child_process';
import { isIP } from 'node:net';
import { promisify } from 'node:util';

import {
    BadRequestException,
    Injectable,
    Logger,
    OnApplicationShutdown,
    ServiceUnavailableException,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';

import { limits, plan } from './shaping';
import { StatsService } from './stats.service';

const run = promisify(execFile);
const iface = process.env.WARD_SHAPE_INTERFACE || '';

@Injectable()
export class ShapingService implements OnApplicationShutdown {
    private busy = false;
    private expires = 0;
    private readonly log = new Logger(ShapingService.name);
    private readonly active = new Map<string, { rate: number; handle: string }>();
    private next = 1;

    constructor(private readonly stats: StatsService) {}

    private async tc(...args: string[]) {
        const { stdout } = await run('/usr/sbin/tc', args, { timeout: 3000, maxBuffer: 8388608 });
        return stdout;
    }

    // After an unclean exit the host network namespace can outlive the container.
    // Recover only our reserved flower handles. Never flush a device's qdiscs.
    async onApplicationBootstrap() {
        if (!/^[a-zA-Z0-9_.-]{1,15}$/.test(iface)) return;
        try {
            for (const direction of ['ingress', 'egress']) {
                const entries = JSON.parse(
                    await this.tc('-j', 'filter', 'show', 'dev', iface, direction),
                );
                for (const f of entries) {
                    const handle = Number(f.options?.handle);
                    if (f.kind !== 'flower' || !Number.isInteger(handle) || handle >>> 24 !== 0x57)
                        continue;
                    if (
                        !(
                            (f.protocol === 'ip' && f.pref === 49101) ||
                            (f.protocol === 'ipv6' && f.pref === 49102)
                        )
                    )
                        continue;
                    await this.tc(
                        'filter',
                        'del',
                        'dev',
                        iface,
                        direction,
                        'protocol',
                        f.protocol,
                        'pref',
                        String(f.pref),
                        'handle',
                        '0x' + handle.toString(16),
                        'flower',
                    );
                }
            }
        } catch (error) {
            this.log.warn('Не удалось проверить фильтры tc: ' + String(error));
        }
    }

    private async reconcile(desired: Map<string, number>) {
        if (desired.size && !this.active.size) {
            const queues = JSON.parse(await this.tc('-j', 'qdisc', 'show', 'dev', iface));
            if (!queues.some((q: { kind: string }) => q.kind === 'clsact')) {
                await this.tc('qdisc', 'add', 'dev', iface, 'clsact');
            }
        }
        for (const key of new Set([...this.active.keys(), ...desired.keys()])) {
            const old = this.active.get(key);
            const rate = desired.get(key);
            if (rate === old?.rate) continue;
            const [direction, ip] = key.split(' ');
            const v4 = isIP(ip) === 4;
            const handle = old?.handle ?? '0x57' + (this.next++).toString(16).padStart(6, '0');
            const args = [
                'dev',
                iface,
                direction,
                'protocol',
                v4 ? 'ip' : 'ipv6',
                'pref',
                v4 ? '49101' : '49102',
                'handle',
                handle,
                'flower',
            ];
            if (rate) {
                await this.tc(
                    'filter',
                    old ? 'change' : 'add',
                    ...args,
                    direction === 'egress' ? 'dst_ip' : 'src_ip',
                    ip,
                    'action',
                    'police',
                    'rate',
                    rate + 'kbit',
                    'burst',
                    Math.max(64, Math.ceil(rate / 80)) + 'k',
                    'conform-exceed',
                    'drop/ok',
                );
                this.active.set(key, { rate, handle });
            } else {
                await this.tc('filter', 'del', ...args);
                this.active.delete(key);
            }
        }
    }

    public async apply(input: unknown) {
        const parsed = limits.safeParse(input);
        if (!parsed.success) throw new BadRequestException('Invalid speed limits');
        const rules = parsed.data;
        if (!/^[a-zA-Z0-9_.-]{1,15}$/.test(iface) || this.busy)
            throw new ServiceUnavailableException();
        this.busy = true;
        try {
            const ips = await this.stats.getUsersIpList(true);
            if (!ips.isOk) throw new ServiceUnavailableException();
            await this.reconcile(plan(ips.response.users, rules));
            this.expires = Date.now() + 180000;
            return { response: { filters: this.active.size } };
        } finally {
            this.busy = false;
        }
    }

    @Interval(15000)
    async expire() {
        if (this.busy || !this.active.size || Date.now() < this.expires) return;
        this.busy = true;
        try {
            await this.reconcile(new Map());
        } catch (error) {
            this.log.error(error);
        } finally {
            this.busy = false;
        }
    }

    async onApplicationShutdown() {
        this.expires = 0;
        await this.expire();
    }
}
