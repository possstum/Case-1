import { prisma } from "@/lib/prisma";
import { ReleaseItem } from "@/lib/contracts/domain";
import { prismaReleaseToDomain } from "@/lib/services/variantMapper";

export async function getReleaseItemById(releaseItemId: string): Promise<ReleaseItem | null> {
    const row = await prisma.releaseItem.findUnique({
        where: { id: releaseItemId },
        include: { variants: true },
    });

    if (!row) return null;

    return prismaReleaseToDomain(row);
}

export async function getReleaseItemsByIds(releaseItemIds: string[]): Promise<ReleaseItem[]> {
    if (releaseItemIds.length === 0) return [];

    const rows = await prisma.releaseItem.findMany({
        where: { id: { in: releaseItemIds } },
        include: { variants: true },
    });

    return rows.map(prismaReleaseToDomain);
}
