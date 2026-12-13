import { isIP } from 'node:net';
import { z } from 'zod';

export const limits = z
    .array(
        z.object({
            id: z.string().regex(/^[1-9][0-9]{0,18}$/),
            down: z.number().int().min(0).max(10000000),
            up: z.number().int().min(0).max(10000000),
        }),
    )
    .max(50000);

export function plan(
    users: { userId: string; ips: { ip: string }[] }[],
    policies: z.infer<typeof limits>,
) {
    const byId = new Map(policies.map((p) => [p.id, p]));
    const owners = new Map<string, string>();
    for (const { userId, ips } of users) {
        for (const { ip } of ips) {
            if (!isIP(ip) || ip.includes('%')) continue;
            const prior = owners.get(ip);
            owners.set(ip, prior === undefined || prior === userId ? userId : '');
        }
    }
    const rules = new Map<string, number>();
    for (const [ip, id] of owners) {
        const p = byId.get(id);
        if (!p) continue;
        if (p.down) rules.set('egress ' + ip, p.down);
        if (p.up) rules.set('ingress ' + ip, p.up);
    }
    return rules;
}
