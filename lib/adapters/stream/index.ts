import { StreamDonor } from "@/lib/contracts/adapters";
import { StreamDonorProvider } from "@/lib/contracts/domain";
import { soundcloudDonor } from "@/lib/adapters/stream/soundcloudDonor";
import { telegramDonor } from "@/lib/adapters/stream/telegramDonor";
import { vkDonor } from "@/lib/adapters/stream/vkDonor";
import { youtubeDonor } from "@/lib/adapters/stream/youtubeDonor";

const donors: Record<StreamDonorProvider, StreamDonor> = {
    youtube: youtubeDonor,
    vk: vkDonor,
    telegram: telegramDonor,
    soundcloud: soundcloudDonor,
};

export function resolveDonorOrder(preferred: StreamDonorProvider[] = []): StreamDonorProvider[] {
    const defaultOrder: StreamDonorProvider[] = ["youtube", "vk", "telegram", "soundcloud"];
    if (preferred.length === 0) return defaultOrder;

    const merged = [...preferred, ...defaultOrder];
    return Array.from(new Set(merged));
}

export function getStreamDonor(provider: StreamDonorProvider): StreamDonor {
    return donors[provider];
}
