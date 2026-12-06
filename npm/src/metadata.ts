import type {
  QualificationProvenance,
  Organism,
  ProfileId,
  ReceptorLocus,
  ReferencePackId
} from "./contracts.js";

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if ((typeof value !== "object" && typeof value !== "function") || value === null) return value;
  const object = value as object;
  if (seen.has(object)) return value;
  seen.add(object);
  for (const key of Reflect.ownKeys(object)) {
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    if (descriptor !== undefined && "value" in descriptor) deepFreeze(descriptor.value, seen);
  }
  return Object.freeze(object) as T;
}

type DeepReadonly<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly (infer Item)[]
    ? readonly DeepReadonly<Item>[]
    : T extends object
      ? { readonly [Key in keyof T]: DeepReadonly<T[Key]> }
      : T;

type RuntimeLimitDescriptors = DeepReadonly<{
  compressedReferenceBytes: number;
  decompressedReferenceBytes: number;
  referenceManifestBytes: number;
  referenceRecords: number;
  headerBytes: number;
  referenceRecordBases: number;
  totalReferenceBases: number;
  queryBytes: number;
  queryTransportBytes: number;
  publicBatchSize: number;
  retainedContextEstimatedBytes: number;
}>;

type PackageMetadata = DeepReadonly<{
  name: typeof PACKAGE_NAME;
  version: typeof VERSION;
  license: "SEE LICENSE IN LICENSES.md";
  researchOnly: typeof RESEARCH_ONLY;
  publicationStatus: typeof PUBLICATION_STATUS;
  useLimitation: typeof USE_LIMITATION;
}>;

export const PACKAGE_NAME = "@obenno/cdr3po" as const;
export const VERSION = "1.1.0" as const;
export const RESEARCH_ONLY = true as const;
export const PUBLICATION_STATUS = "APPROVED_FOR_PUBLIC_NPM" as const;
export const USE_LIMITATION = "not-validated-for-clinical-diagnosis-or-treatment" as const;
export const INTERNAL_RUNTIME_ALGORITHM = deepFreeze({
  id: "trust4-standalone-port",
  sourceBaselineVersion: "v1.1.10",
  sourceBaselineCommit: "4032f90b82b3cca6d56aaa7645cc7ee51dd3889c"
} as const);
export const INTERNAL_QUERY_PREPARATION_POLICY_ID = "iupac-query-preparation/1" as const;
export const INTERNAL_RUNTIME_LIMIT_POLICY_ID = "runtime-limits/2" as const;

export const COMPARED_FIELDS = deepFreeze([
  "sequence",
  "rev_comp",
  "v_call",
  "d_call",
  "j_call",
  "c_call",
  "v_cigar",
  "d_cigar",
  "j_cigar",
  "c_cigar",
  "sequence_alignment",
  "germline_alignment",
  "cdr1",
  "cdr2",
  "junction",
  "junction_aa",
  "productive",
  "v_identity",
  "j_identity",
  "complete_vdj"
] as const);

export const RUNTIME_LIMITS: RuntimeLimitDescriptors = deepFreeze({
  compressedReferenceBytes: 65_536,
  decompressedReferenceBytes: 524_288,
  referenceManifestBytes: 65_536,
  referenceRecords: 2_048,
  headerBytes: 256,
  referenceRecordBases: 4_096,
  totalReferenceBases: 380_000,
  queryBytes: 8_192,
  queryTransportBytes: 32_768,
  publicBatchSize: 1,
  retainedContextEstimatedBytes: 67_108_864
});

export interface ReferencePackDescriptor {
  readonly id: ReferencePackId;
  readonly asset: string;
  readonly speciesName: string;
  readonly taxon: number;
  readonly rawSha256: string;
  readonly compressedSha256: string;
  readonly rawBytes: number;
  readonly compressedBytes: number;
  readonly records: number;
  readonly fastaPolicy: string;
  readonly upstreamFileCommit: string;
  readonly upstreamPath: string;
}

export interface QualificationCorpusFileDescriptor {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface CompatibilityProfileDescriptor {
  readonly schema: "cdr3po.compatibility-profile/1";
  readonly id: ProfileId;
  readonly revision: number;
  readonly organism: Organism;
  readonly loci: readonly ReceptorLocus[];
  readonly referencePack: ReferencePackDescriptor;
  readonly trust4Baseline: { readonly version: string; readonly commit: string };
  readonly qualificationCorpus: {
    readonly id: string;
    readonly records: number;
    readonly manifestSha256: string;
    readonly sourceManifestSha256: string;
    readonly selectionImplementationSha256: string;
    readonly fastaFiles: readonly QualificationCorpusFileDescriptor[];
  };
  readonly invocation: { readonly id: string; readonly command: string };
  readonly comparedFields: readonly string[];
  readonly queryPreparationPolicy: string;
  readonly runtimeLimitPolicy: string;
  readonly qualificationState: string;
  readonly qualificationEvidenceId: string | null;
  readonly researchOnly: true;
  readonly useLimitation: typeof USE_LIMITATION;
}

const HUMAN_PACK: ReferencePackDescriptor = deepFreeze({
  id: "human-bcr@1",
  asset: "references/human-bcr@1.fa.gz",
  speciesName: "Homo sapiens",
  taxon: 9_606,
  rawSha256: "f9bb920092a2b4aab4b17d81057f8e1cda35403e743123d4f9c39b02a4c2a8a2",
  compressedSha256: "81ec9f11362b52a24d74e79fc57e087014fe162eb5cf69132b4e174ecbcb7327",
  rawBytes: 346_201,
  compressedBytes: 35_931,
  records: 1_069,
  fastaPolicy: "trust4-human-imgt-c-fasta/1",
  upstreamFileCommit: "3ba7cac983ca110eb06d6759085e990440886a09",
  upstreamPath: "human_IMGT+C.fa"
});

const MOUSE_PACK: ReferencePackDescriptor = deepFreeze({
  id: "mouse-bcr@1",
  asset: "references/mouse-bcr@1.fa.gz",
  speciesName: "Mus musculus",
  taxon: 10_090,
  rawSha256: "76daf9a5d1374f815ff4dd44ca45ff9c6961b605af42945b836f7780069506e2",
  compressedSha256: "f26e3ee7c4e61ace9962aa4a6803e006f6b51eda5a4b776ee7f6c5ce52c00a75",
  rawBytes: 369_194,
  compressedBytes: 39_860,
  records: 1_146,
  fastaPolicy: "trust4-mouse-imgt-c-fasta/1",
  upstreamFileCommit: "cfc3f59a1969a329a075f116e422140ba8436653",
  upstreamPath: "mouse/mouse_IMGT+C.fa"
});

const CORPUS = deepFreeze({
  id: "qualification-natural-v1",
  records: 300,
  manifestSha256: "43df2e16b59ca389c438fee5b122b200dfb5565194efd339b060a982adcaf5a3",
  sourceManifestSha256: "a8952468325d0d876211f5155af94eb4025cc443500c8fb16a1e4fa71dbd8a2d",
  selectionImplementationSha256: "575efaf05c2879afc7fca859464fda9a384ecf42afbb64d00ec8d5db96700495",
  fastaFiles: [
    { path: "human-igh.fa", bytes: 31_013, sha256: "2bee3e236d1a01f66b55b644a94c5da4ef37b4699896d34b17ae18973ddf56d1" },
    { path: "human-igk.fa", bytes: 29_414, sha256: "ece148f4cdb882143311d9ffe0c1f2695ddb256f98457cb7db83f0742a4bad82" },
    { path: "human-igl.fa", bytes: 33_683, sha256: "37f164ae9d3d50ba9100719dba692d42419b5f3f5dfbeeb9edff8e103058898d" },
    { path: "mouse-igh.fa", bytes: 30_998, sha256: "95b5811017138235ccf64cc116bd2eed573fdb026a7fca538b1fe29c4c1e00d7" },
    { path: "mouse-igk.fa", bytes: 27_941, sha256: "42295de0e6c113cd50a271b66065c018748d5b1f91683dc29f7d951a6ef027f1" },
    { path: "mouse-igl.fa", bytes: 27_798, sha256: "3687165fbdfe59aa6f3129be001dd61e9b47eb850c9b8f86ae5f41587252b614" }
  ]
});

const INVOCATION = deepFreeze({
  id: "trust4-oracle-isolated-v1",
  command: "LC_ALL=C TZ=UTC annotator -f {reference} -a {query} --fasta --noImpute --outputFormat 1 -t 1 -o {output_prefix}; one query per new job directory"
});

export const REFERENCE_PACKS: DeepReadonly<ReferencePackDescriptor[]> = deepFreeze([
  HUMAN_PACK,
  MOUSE_PACK
]);

export const COMPATIBILITY_PROFILES: DeepReadonly<CompatibilityProfileDescriptor[]> = deepFreeze([
  {
    schema: "cdr3po.compatibility-profile/1",
    id: "human-bcr",
    revision: 3,
    organism: "human",
    loci: ["IGH", "IGK", "IGL"] as const,
    referencePack: HUMAN_PACK,
    trust4Baseline: {
      version: INTERNAL_RUNTIME_ALGORITHM.sourceBaselineVersion,
      commit: INTERNAL_RUNTIME_ALGORITHM.sourceBaselineCommit
    },
    qualificationCorpus: CORPUS,
    invocation: INVOCATION,
    comparedFields: COMPARED_FIELDS,
    queryPreparationPolicy: INTERNAL_QUERY_PREPARATION_POLICY_ID,
    runtimeLimitPolicy: INTERNAL_RUNTIME_LIMIT_POLICY_ID,
    qualificationState: "qualified",
    qualificationEvidenceId: "cdr3po-1.1.0-bcr-qualification-2026-12-06",
    researchOnly: true,
    useLimitation: USE_LIMITATION
  },
  {
    schema: "cdr3po.compatibility-profile/1",
    id: "mouse-bcr",
    revision: 3,
    organism: "mouse",
    loci: ["IGH", "IGK", "IGL"] as const,
    referencePack: MOUSE_PACK,
    trust4Baseline: {
      version: INTERNAL_RUNTIME_ALGORITHM.sourceBaselineVersion,
      commit: INTERNAL_RUNTIME_ALGORITHM.sourceBaselineCommit
    },
    qualificationCorpus: CORPUS,
    invocation: INVOCATION,
    comparedFields: COMPARED_FIELDS,
    queryPreparationPolicy: INTERNAL_QUERY_PREPARATION_POLICY_ID,
    runtimeLimitPolicy: INTERNAL_RUNTIME_LIMIT_POLICY_ID,
    qualificationState: "qualified",
    qualificationEvidenceId: "cdr3po-1.1.0-bcr-qualification-2026-12-06",
    researchOnly: true,
    useLimitation: USE_LIMITATION
  }
]);

export function qualificationContractForReference(
  profile?: CompatibilityProfileDescriptor
): DeepReadonly<{
  unspecifiedScope: QualificationProvenance;
  knownScope: QualificationProvenance;
}> {
  if (profile === undefined) {
    const custom = { status: "unqualified", evidenceId: null, reason: "CUSTOM_REFERENCE" } as const;
    return deepFreeze({ unspecifiedScope: custom, knownScope: custom });
  }
  const unspecifiedScope = {
    status: "unqualified",
    evidenceId: null,
    reason: "SCOPE_UNVERIFIED"
  } as const;
  const knownScope =
    profile.trust4Baseline.version !== INTERNAL_RUNTIME_ALGORITHM.sourceBaselineVersion ||
    profile.trust4Baseline.commit !== INTERNAL_RUNTIME_ALGORITHM.sourceBaselineCommit
      ? {
          status: "unqualified" as const,
          evidenceId: null,
          reason: "ALGORITHM_BASELINE_MISMATCH"
        }
      : profile.qualificationState === "qualified" &&
          profile.qualificationEvidenceId !== null &&
          profile.qualificationEvidenceId.length > 0
        ? {
            status: "qualified" as const,
            evidenceId: profile.qualificationEvidenceId,
            reason: null
          }
        : {
            status: "unqualified" as const,
            evidenceId: null,
            reason: "PROFILE_NOT_QUALIFIED"
          };
  return deepFreeze({ unspecifiedScope, knownScope });
}

export const PACKAGE_METADATA: PackageMetadata = deepFreeze({
  name: PACKAGE_NAME,
  version: VERSION,
  license: "SEE LICENSE IN LICENSES.md",
  researchOnly: RESEARCH_ONLY,
  publicationStatus: PUBLICATION_STATUS,
  useLimitation: USE_LIMITATION
});

export interface ReferenceManifestEntry {
  readonly id: ReferencePackId;
  readonly profile: ProfileId;
  readonly species: { readonly name: string; readonly taxon: number };
  readonly qualifiedLoci: readonly ReceptorLocus[];
  readonly asset: string;
  readonly compression: { readonly format: "gzip"; readonly deterministic: true };
  readonly compressed: { readonly bytes: number; readonly sha256: string };
  readonly raw: { readonly bytes: number; readonly records: number; readonly sha256: string };
  readonly fastaPolicy: string;
  readonly upstream: {
    readonly project: "TRUST4";
    readonly tag: "v1.1.10";
    readonly commit: string;
    readonly fileCommit: string;
    readonly path: string;
  };
  readonly rightsDecision: string;
  readonly rightsEvidenceIds: readonly string[];
  readonly componentRights: readonly { readonly component: string; readonly status: string }[];
  readonly licenseEntries: readonly string[];
  readonly notices: readonly string[];
  readonly qualificationCorpus: string;
  readonly researchOnly: true;
}

export interface ReferenceManifest {
  readonly schema: "cdr3po.reference-manifest/1";
  readonly package: { readonly name: typeof PACKAGE_NAME; readonly version: typeof VERSION };
  readonly packageVersion: typeof VERSION;
  readonly publication: {
    readonly status: typeof PUBLICATION_STATUS;
    readonly researchOnly: true;
  };
  readonly notices: readonly string[];
  readonly packs: readonly ReferenceManifestEntry[];
}

const PACKAGE_NOTICES = deepFreeze(["LICENSE", "LICENSES.md", "NOTICE", "README.md"] as const);

function manifestEntry(
  profile: CompatibilityProfileDescriptor,
  componentRights: readonly { readonly component: string; readonly status: string }[]
): ReferenceManifestEntry {
  const pack = profile.referencePack;
  return deepFreeze({
    id: pack.id,
    profile: profile.id,
    species: { name: pack.speciesName, taxon: pack.taxon },
    qualifiedLoci: profile.loci,
    asset: pack.asset,
    compression: { format: "gzip" as const, deterministic: true as const },
    compressed: { bytes: pack.compressedBytes, sha256: pack.compressedSha256 },
    raw: { bytes: pack.rawBytes, records: pack.records, sha256: pack.rawSha256 },
    fastaPolicy: pack.fastaPolicy,
    upstream: {
      project: "TRUST4" as const,
      tag: "v1.1.10" as const,
      commit: profile.trust4Baseline.commit,
      fileCommit: pack.upstreamFileCommit,
      path: pack.upstreamPath
    },
    rightsDecision: "APPROVED_FOR_PUBLIC_NPM",
    rightsEvidenceIds: ["trust4-npm-rights-review-2026-12-03"],
    componentRights: componentRights.map((entry) => ({ ...entry })),
    licenseEntries:
      profile.id === "human-bcr"
        ? [
            "adapted-trust4-software-mit",
            "cdr3po-software-mit",
            "human-coordinate-derived-c-genomic-reuse",
            "imgt-derived-vdj-cc-by-4.0"
          ]
        : [
            "adapted-trust4-software-mit",
            "cdr3po-software-mit",
            "imgt-derived-vdj-cc-by-4.0",
            "mouse-c-imgt-cc-by-4.0"
          ],
    notices: PACKAGE_NOTICES,
    qualificationCorpus: profile.qualificationCorpus.id,
    researchOnly: true as const
  });
}

export const INTERNAL_REFERENCE_MANIFEST: DeepReadonly<ReferenceManifest> = deepFreeze({
  schema: "cdr3po.reference-manifest/1" as const,
  package: { name: PACKAGE_NAME, version: VERSION },
  packageVersion: VERSION,
  publication: { status: PUBLICATION_STATUS, researchOnly: true as const },
  notices: PACKAGE_NOTICES,
  packs: [
    manifestEntry(COMPATIBILITY_PROFILES[0], [
      { component: "human-coordinate-derived-c", status: "APPROVED_FOR_PUBLIC_NPM" },
      { component: "imgt-derived-vdj", status: "APPROVED_FOR_PUBLIC_NPM" }
    ]),
    manifestEntry(COMPATIBILITY_PROFILES[1], [
      { component: "imgt-derived-vdj", status: "APPROVED_FOR_PUBLIC_NPM" },
      { component: "mouse-c", status: "APPROVED_FOR_PUBLIC_NPM" }
    ])
  ]
});

export function profileDescriptor(id: ProfileId): CompatibilityProfileDescriptor | undefined {
  return COMPATIBILITY_PROFILES.find((profile) => profile.id === id);
}

export function manifestEntryForProfile(id: ProfileId): ReferenceManifestEntry | undefined {
  return INTERNAL_REFERENCE_MANIFEST.packs.find((entry) => entry.profile === id);
}
