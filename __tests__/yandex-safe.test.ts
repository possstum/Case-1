describe("yandex safe mode", () => {
    const originalMode = process.env.YANDEX_SAFE_MODE;

    afterEach(() => {
        jest.resetModules();
        jest.clearAllMocks();

        if (typeof originalMode === "undefined") {
            delete process.env.YANDEX_SAFE_MODE;
        } else {
            process.env.YANDEX_SAFE_MODE = originalMode;
        }
    });

    test("returns UNKNOWN when checks are disabled (OFF)", async () => {
        process.env.YANDEX_SAFE_MODE = "OFF";
        const cachedAt = new Date("2026-03-10T00:00:00.000Z");
        const findUnique = jest.fn().mockResolvedValue({
            trackId: "123",
            isAvailable: false,
            lastChecked: cachedAt,
        });

        jest.doMock("../lib/prisma", () => ({
            prisma: {
                yandexPresenceCache: {
                    findUnique,
                    upsert: jest.fn(),
                },
            },
        }));

        const { checkPresenceSafe, currentSafeMode } = await import("../lib/integrations/yandexSafe");
        expect(currentSafeMode).toBe("OFF");

        const result = await checkPresenceSafe("123", false);

        expect(result).toMatchObject({
            status: "UNKNOWN",
            source: "SAFE_MODE",
            reason: "CHECK_DISABLED",
        });
        expect(result.cachedAt?.toISOString()).toBe(cachedAt.toISOString());
    });
});
