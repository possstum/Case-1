import { StreamDonor } from "@/lib/contracts/adapters";

export const telegramDonor: StreamDonor = {
    donor: "telegram",
    async resolve() {
        const streamUrl = process.env.TELEGRAM_DONOR_STREAM_URL;
        if (!streamUrl) return null;

        return {
            provider: "telegram",
            streamType: "telegram_extract",
            streamUrl,
            expiresAt: new Date(Date.now() + 60 * 1000).toISOString(),
        };
    },
};
