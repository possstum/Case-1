import { redis } from "../lib/redis";

function makeKey(name: string): string {
    return `test:redis:${name}:${Date.now()}:${Math.random().toString(16).slice(2)}`;
}

describe("redis fallback compatibility", () => {
    test("queue operations are FIFO via rpush/lpop", async () => {
        const key = makeKey("queue");
        await redis.del(key);

        expect(await redis.rpush(key, "first")).toBe(1);
        expect(await redis.rpush(key, "second")).toBe(2);
        expect(await redis.rpush(key, "third")).toBe(3);

        expect(await redis.lpop(key)).toBe("first");
        expect(await redis.lpop(key)).toBe("second");
        expect(await redis.lpop(key)).toBe("third");
        expect(await redis.lpop(key)).toBeNull();
        expect(await redis.exists(key)).toBe(0);
    });

    test("set operations work via sadd/spop/exists", async () => {
        const key = makeKey("set");
        await redis.del(key);

        expect(await redis.exists(key)).toBe(0);
        expect(await redis.sadd(key, "a")).toBe(1);
        expect(await redis.sadd(key, "a")).toBe(0);
        expect(await redis.sadd(key, "b")).toBe(1);
        expect(await redis.exists(key)).toBe(1);

        const first = await redis.spop(key);
        const second = await redis.spop(key);
        const popped = [first, second].filter(Boolean).sort();

        expect(popped).toEqual(["a", "b"]);
        expect(await redis.spop(key)).toBeNull();
        expect(await redis.exists(key)).toBe(0);
    });

    test("type conflicts are converted gracefully without WRONGTYPE failures", async () => {
        const key = makeKey("conversion");
        await redis.del(key);

        await redis.set(key, "seed");
        expect(await redis.rpush(key, "tail")).toBe(2);
        expect(await redis.lpop(key)).toBe("seed");
        expect(await redis.lpop(key)).toBe("tail");

        await redis.rpush(key, "x");
        await redis.rpush(key, "y");
        expect(await redis.sadd(key, "z")).toBe(1);

        const popped = new Set<string>();
        const one = await redis.spop(key);
        const two = await redis.spop(key);
        const three = await redis.spop(key);
        if (one) popped.add(one);
        if (two) popped.add(two);
        if (three) popped.add(three);

        expect(popped).toEqual(new Set(["x", "y", "z"]));
    });
});
