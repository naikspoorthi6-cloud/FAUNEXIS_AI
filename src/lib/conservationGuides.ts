import type { ConservationStatusCode } from '../types/faunexis';

export interface GuidePoint {
  title: string;
  detail: string;
}

export interface ConservationOrganization {
  name: string;
  focus: string;
  description: string;
  url: string;
}

export const IUCN_ORDERED_CODES: ConservationStatusCode[] = [
  'CR',
  'EN',
  'VU',
  'NT',
  'LC',
  'DD',
  'NE',
  'EW',
  'EX',
];

export const CONSERVATION_GUIDELINES: GuidePoint[] = [
  {
    title: 'Never share exact locations of rare wildlife',
    detail:
      'Disable GPS geotagging before posting images of threatened species, nesting sites, roosts, or dens. Poachers and heavy foot traffic can quickly disturb or endanger vulnerable populations.',
  },
  {
    title: 'Observe quietly from a safe distance',
    detail:
      'If an animal changes direction, stops feeding, raises its head repeatedly, or gives an alarm call, you are too close. Back away slowly and let it resume natural behaviour.',
  },
  {
    title: 'Do not feed or touch wild animals',
    detail:
      'Human food harms wildlife nutrition, spreads disease, and creates dependency that often leads to aggressive encounters or road collisions.',
  },
  {
    title: 'Keep pets leashed in natural areas',
    detail:
      'Even friendly pets can chase ground-nesting birds, stress young mammals, and introduce parasites or pathogens into wild populations.',
  },
  {
    title: 'Report injured wildlife or illegal activity properly',
    detail:
      'Contact licensed wildlife rehabilitators or local forestry and conservation authorities rather than attempting to capture or transport an injured wild animal yourself.',
  },
];

export const HABITAT_PROTECTION_POINTS: GuidePoint[] = [
  {
    title: 'Stay on established trails',
    detail:
      'Cutting off-trail compacts soil, crushes native seedlings, disturbs burrows, and spreads invasive plant seeds attached to boots and gear.',
  },
  {
    title: 'Pack out every piece of waste',
    detail:
      'Plastic wrappers, fishing line, bottle caps, and even biodegradable food scraps alter local foraging patterns and cause fatal entanglement or ingestion.',
  },
  {
    title: 'Protect freshwater sources',
    detail:
      'Avoid washing with soap, sunscreen, or detergents in streams, lakes, or wetlands. Amphibians and aquatic insects are highly sensitive to chemical runoff.',
  },
  {
    title: 'Support native plants and dark skies at home',
    detail:
      'Planting native species provides food and shelter for pollinators and birds. Shielding outdoor lights at night reduces disorientation for migrating birds and nocturnal insects.',
  },
];

export const RESPONSIBLE_PHOTOGRAPHY_POINTS: GuidePoint[] = [
  {
    title: 'Use a telephoto lens or zoom instead of approaching',
    detail:
      'Optical zoom captures crisp detail while preserving an animal’s comfort zone. A better photograph is never worth putting an animal under stress.',
  },
  {
    title: 'Avoid flash, especially at night or near nests',
    detail:
      'Sudden bright flashes temporarily impair the night vision of owls, amphibians, reptiles, and nocturnal mammals, exposing them to predators or collisions.',
  },
  {
    title: 'Never bait, flush, or use audio playback',
    detail:
      'Luring animals with food or playing recorded bird calls diverts energy away from feeding and parenting and exposes territory holders to competitors and predators.',
  },
  {
    title: 'Respect breeding and nesting seasons',
    detail:
      'Keep extra distance from nests, burrows, rookeries, and dens. Repeated disturbance can cause parents to abandon eggs or dependent young.',
  },
  {
    title: 'Keep frames honest and leave habitats intact',
    detail:
      'Do not trim branches, move rocks, or clear foliage around nests or resting animals to get a cleaner background—that cover protects them from weather and predators.',
  },
];

export const MAJOR_THREATS_TO_WILDLIFE: GuidePoint[] = [
  {
    title: 'Habitat loss and fragmentation',
    detail:
      'Deforestation, wetland drainage, urban expansion, and intensive agriculture shrink living spaces and split populations into isolated pockets that struggle to breed and migrate.',
  },
  {
    title: 'Climate change',
    detail:
      'Rising temperatures, shifting rainfall, marine heatwaves, and extreme wildfires alter food availability, breeding timing, and suitable ranges faster than many species can adapt.',
  },
  {
    title: 'Overexploitation and illegal wildlife trade',
    detail:
      'Unsustainable hunting, overfishing, logging, and trafficking for parts or the exotic pet trade push many slow-reproducing species toward extinction.',
  },
  {
    title: 'Pollution',
    detail:
      'Pesticides, industrial runoff, oil spills, microplastics, and noise or light pollution degrade ecosystems on land and at sea.',
  },
  {
    title: 'Invasive species and emerging diseases',
    detail:
      'Non-native predators, competitors, and pathogens introduced through global travel and trade severely impact island and isolated ecosystems with no natural defenses.',
  },
];

export const CONSERVATION_ORGANIZATIONS: ConservationOrganization[] = [
  {
    name: 'IUCN Red List of Threatened Species',
    focus: 'Global conservation assessments',
    description:
      'The world’s most comprehensive inventory of the global conservation status, population trends, and extinction risks of biological species.',
    url: 'https://www.iucnredlist.org/',
  },
  {
    name: 'World Wide Fund for Nature (WWF)',
    focus: 'Habitats & flagship species',
    description:
      'Works across forests, freshwater, oceans, wildlife, and climate initiatives in partnership with local communities worldwide.',
    url: 'https://www.worldwildlife.org/',
  },
  {
    name: 'Wildlife Conservation Society (WCS)',
    focus: 'Field science & protected areas',
    description:
      'Combines field research, community-led conservation, and policy work to protect wildlife and wild places globally.',
    url: 'https://www.wcs.org/',
  },
  {
    name: 'BirdLife International',
    focus: 'Avian & biodiversity conservation',
    description:
      'A global partnership of national conservation organizations protecting birds, their habitats, and Key Biodiversity Areas.',
    url: 'https://www.birdlife.org/',
  },
  {
    name: 'Conservation International',
    focus: 'Ecosystem & climate protection',
    description:
      'Uses science, policy, and partnerships to safeguard critical biodiversity hotspots, oceans, and tropical forests.',
    url: 'https://www.conservation.org/',
  },
  {
    name: 'CITES',
    focus: 'International wildlife trade',
    description:
      'The Convention on International Trade in Endangered Species ensures international trade in wild animals and plants does not threaten their survival.',
    url: 'https://cites.org/',
  },
  {
    name: 'GBIF',
    focus: 'Open biodiversity data',
    description:
      'The Global Biodiversity Information Facility provides free, open access to peer-curated biodiversity and species occurrence data worldwide.',
    url: 'https://www.gbif.org/',
  },
];
