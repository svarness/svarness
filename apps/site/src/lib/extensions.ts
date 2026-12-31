import { extension_display_name } from '@svarness/domain';
import type { official_extensions } from './server/extensions.ts';

export type Listing = {
	name: string;
	displayName?: string;
	publisher?: string;
	description: string;
	monthly?: number;
	image?: string;
	video?: string;
};

type Guide = ReturnType<typeof official_extensions>[number];

export type Card = Omit<Guide, 'href'> & {
	href?: string;
	listing?: Listing;
};

export function extension_cards(
	guides: Guide[],
	listings: Listing[],
): Card[] {
	const packages = new Map(listings.map((item) => [item.name, item]));

	const cards: Card[] = guides.map((guide) => {
		const [pkg] = guide.packages;
		const listing = packages.get(pkg);
		packages.delete(pkg);

		return {
			...guide,
			name: listing?.displayName || guide.name,
			image: guide.image ?? listing?.image,
			listing,
		};
	});

	for (const listing of packages.values()) {
		cards.push({
			name: extension_display_name(listing.name, listing.displayName),
			packages: [listing.name],
			image: listing.image,
			prompt: 'Install this svarness extension.',
			next: listing.description,
			listing,
		});
	}

	return cards;
}

export function filter_cards(cards: Card[], params: URLSearchParams) {
	const search = params.get('q')?.trim().toLowerCase();

	const publisher = cards.some((card) => card.listing)
		? params.get('name')?.toLowerCase()
		: undefined;

	const type = params.get('type');

	const filtered = cards.filter(
		({ href, name, listing, packages, next }) => {
			if (type === 'official' && !href) return false;

			if (type === 'community' && href) return false;

			if (
				publisher &&
				listing?.publisher?.toLowerCase() !== publisher
			)
				return false;

			return (
				!search ||
				[
					name,
					packages[0],
					next,
					listing?.publisher,
					listing?.description,
				].some((value) => value?.toLowerCase().includes(search))
			);
		},
	);

	switch (params.get('sort')) {
		case 'name':
			return filtered.sort((a, b) => a.name.localeCompare(b.name));
		case 'downloads':
			return filtered.sort(
				(a, b) =>
					(b.listing?.monthly ?? 0) - (a.listing?.monthly ?? 0),
			);
		default:
			return filtered;
	}
}
