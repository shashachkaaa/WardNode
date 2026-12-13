const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const path = require('node:path');
const output = ts.transpileModule(
    fs.readFileSync(path.join(__dirname, '../src/modules/stats/shaping.ts'), 'utf8'),
    {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    },
);
const logic = {};
new Function('exports', 'require', output.outputText)(logic, require);

test('reject invalid rates, ambiguous IPs and invalid addresses', () => {
    const policy = { id: '42', down: 4096, up: 256 };
    assert.equal(logic.limits.safeParse([{ ...policy, down: -1 }]).success, false);
    const users = [
        { userId: '42', ips: [{ ip: '192.0.2.1' }, { ip: '2001:db8::1' }, { ip: 'bad' }] },
        { userId: '43', ips: [{ ip: '192.0.2.1' }] },
    ];
    assert.deepEqual(
        [...logic.plan(users, [policy])],
        [
            ['egress 2001:db8::1', 4096],
            ['ingress 2001:db8::1', 256],
        ],
    );
    assert.equal(logic.plan(users, []).size, 0);
});

test('filter lifecycle and lease expiry with a simulated tc runner', async () => {
    process.env.WARD_SHAPE_INTERFACE = 'eth0';
    const source = fs.readFileSync(
        path.join(__dirname, '../src/modules/stats/shaping.service.ts'),
        'utf8',
    );
    const transpiled = ts.transpileModule(source, {
        compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
            experimentalDecorators: true,
        },
    });
    const service = {};
    new Function('exports', 'require', transpiled.outputText)(service, (mod) =>
        mod === './shaping' ? logic : mod === './stats.service' ? {} : require(mod),
    );
    const instance = new service.ShapingService({
        getUsersIpList: async () => ({
            isOk: true,
            response: { users: [{ userId: '42', ips: [{ ip: '192.0.2.1' }] }] },
        }),
    });
    const calls = [];
    instance.tc = async (...args) => {
        calls.push(args);
        return '[]';
    };
    const policy = { id: '42', down: 4096, up: 256 };
    assert.equal((await instance.apply([policy])).response.filters, 2);
    assert.equal(calls.filter((a) => a[0] === 'filter' && a[1] === 'add').length, 2);
    const before = calls.length;
    await instance.apply([policy]);
    assert.equal(calls.length, before);
    await instance.apply([{ ...policy, up: 0 }]);
    assert.equal(calls.at(-1)[1], 'del');
    instance.expires = 0;
    await instance.expire();
    assert.equal(instance.active.size, 0);
    assert.equal(calls.filter((a) => a[0] === 'filter' && a[1] === 'del').length, 2);
    assert.equal(
        calls.some((a) => a[0] === 'qdisc' && a[1] === 'del'),
        false,
    );
});
