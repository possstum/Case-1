import { StreamDonor } from "@/lib/contracts/adapters";

export const vkDonor: StreamDonor = {
    donor: "vk",
    async resolve() {
        const streamUrl = process.env.VK_DONOR_STREAM_URL;
        if (!streamUrl) return null;

        return {
            provider: "vk",
            streamType: "vk_extract",
            streamUrl,
            expiresAt: new Date(Date.now() + 60 * 1000).toISOString(),
        };
    },
};
