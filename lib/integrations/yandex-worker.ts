import { redis } from "@/lib/redis";
import { isTrackAvailable } from "@/lib/integrations/yandex";
import { prisma } from "@/lib/prisma"; // Adjust based on your prisma singleton path

// This acts as a naive queue processor.
// In a true massive-scale app, you'd use BullMQ. For our needs, a cron endpoint works.
export async function processAvailabilityQueue() {
    console.log("Starting Yandex availability crunch...");
    const MAX_PROCESS = 50;

    let processed = 0;

    // We pop up to MAX_PROCESS items from our redis set
    for (let i = 0; i < MAX_PROCESS; i++) {
        const trackId = await redis.spop("ya_avail_queue");
        if (!trackId) break; // Queue empty

        try {
            const isAvail = await isTrackAvailable(trackId);

            // Upsert result into DB for persistence (as outlined in Step 4.5 prompt schema)
            await prisma.yandexPresenceCache.upsert({
                where: { trackId },
                update: {
                    isAvailable: isAvail,
                    lastChecked: new Date()
                },
                create: {
                    trackId,
                    isAvailable: isAvail,
                    lastChecked: new Date()
                }
            });

            processed++;
        } catch (e) {
            console.error(`Failed pushing availability for ${trackId}:`, e);
            // Put it back in set to try again
            await redis.sadd("ya_avail_queue", trackId);
        }
    }

    return processed;
}
