/**
 * In-Memory Redis Fallback
 * Provides a minimal, graceful degradation for Redis operations
 * so the app can function locally without a Redis instance.
 */

type StringEntry = {
    type: "string";
    value: string;
    expiresAt: number | null;
};

type SetEntry = {
    type: "set";
    value: Set<string>;
    expiresAt: number | null;
};

type ListEntry = {
    type: "list";
    value: string[];
    expiresAt: number | null;
};

type RedisEntry = StringEntry | SetEntry | ListEntry;

class InMemoryRedis {
    private store = new Map<string, RedisEntry>();

    private getEntry(key: string): RedisEntry | null {
        const item = this.store.get(key);
        if (!item) return null;

        if (item.expiresAt !== null && Date.now() > item.expiresAt) {
            this.store.delete(key);
            return null;
        }

        return item;
    }

    private setExpiration(entry: RedisEntry, expiresAt: number | null): RedisEntry {
        return { ...entry, expiresAt } as RedisEntry;
    }

    private toSetEntry(key: string): SetEntry {
        const item = this.getEntry(key);
        if (item?.type === "set") return item;

        const expiresAt = item?.expiresAt ?? null;
        let seed: string[] = [];

        if (item?.type === "string") seed = [item.value];
        if (item?.type === "list") seed = [...item.value];

        const next: SetEntry = {
            type: "set",
            value: new Set(seed),
            expiresAt,
        };

        this.store.set(key, next);
        return next;
    }

    private toListEntry(key: string): ListEntry {
        const item = this.getEntry(key);
        if (item?.type === "list") return item;

        const expiresAt = item?.expiresAt ?? null;
        let seed: string[] = [];

        if (item?.type === "string") seed = [item.value];
        if (item?.type === "set") seed = [...item.value];

        const next: ListEntry = {
            type: "list",
            value: seed,
            expiresAt,
        };

        this.store.set(key, next);
        return next;
    }

    async get(key: string): Promise<string | null> {
        const item = this.getEntry(key);
        if (!item) return null;
        return item.type === "string" ? item.value : null;
    }

    async set(key: string, value: string | number): Promise<"OK"> {
        this.store.set(key, { type: "string", value: String(value), expiresAt: null });
        return "OK";
    }

    async setex(key: string, seconds: number, value: string | number): Promise<"OK"> {
        this.store.set(key, {
            type: "string",
            value: String(value),
            expiresAt: Date.now() + seconds * 1000,
        });
        return "OK";
    }

    async incrby(key: string, increment: number): Promise<number> {
        const item = await this.get(key);
        const parsed = item ? parseInt(item, 10) : 0;
        const current = Number.isNaN(parsed) ? 0 : parsed;
        const next = current + increment;

        const oldEntry = this.getEntry(key);
        this.store.set(key, {
            type: "string",
            value: String(next),
            expiresAt: oldEntry?.expiresAt ?? null,
        });

        return next;
    }

    async expire(key: string, seconds: number): Promise<number> {
        const item = this.getEntry(key);
        if (item) {
            const next = this.setExpiration(item, Date.now() + seconds * 1000);
            this.store.set(key, next);
            return 1;
        }
        return 0;
    }

    async del(key: string): Promise<number> {
        const existed = this.getEntry(key) !== null;
        this.store.delete(key);
        return existed ? 1 : 0;
    }

    async exists(key: string): Promise<number> {
        return this.getEntry(key) ? 1 : 0;
    }

    async sadd(key: string, member: string): Promise<number> {
        const entry = this.toSetEntry(key);
        const before = entry.value.size;
        entry.value.add(member);
        return entry.value.size > before ? 1 : 0;
    }

    async spop(key: string): Promise<string | null> {
        const current = this.getEntry(key);
        if (!current) return null;

        const entry = current.type === "set" ? current : this.toSetEntry(key);
        const value = entry.value.values().next().value as string | undefined;
        if (!value) {
            this.store.delete(key);
            return null;
        }

        entry.value.delete(value);
        if (entry.value.size === 0) {
            this.store.delete(key);
        }

        return value;
    }

    async rpush(key: string, value: string): Promise<number> {
        const entry = this.toListEntry(key);
        entry.value.push(value);
        return entry.value.length;
    }

    async lpop(key: string): Promise<string | null> {
        const entry = this.toListEntry(key);
        const value = entry.value.shift() ?? null;

        if (entry.value.length === 0) {
            this.store.delete(key);
        }

        return value;
    }
}

const globalForRedis = globalThis as unknown as {
    redis: InMemoryRedis | undefined;
};

export const redis = globalForRedis.redis ?? new InMemoryRedis();

if (process.env.NODE_ENV !== "production") {
    globalForRedis.redis = redis;
}
