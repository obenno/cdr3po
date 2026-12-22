export type AnnotationEngine = "trust4-port";
export type Organism = "human" | "mouse";
export type ReceptorLocus = "IGH" | "IGK" | "IGL" | "TRA" | "TRB" | "TRD" | "TRG";
export type ProfileId = "human-bcr" | "mouse-bcr";
export type ReferencePackId = "human-bcr@1" | "mouse-bcr@1";
export type AssetId = "wasm" | ReferencePackId;
export type AssetLocation = string | URL;
export type LocateAsset = (asset: AssetId) => AssetLocation | Promise<AssetLocation>;

export interface GeneCall {
  readonly id: string;
  readonly queryStart: number;
  readonly queryEnd: number;
  readonly referenceStart: number;
  readonly referenceEnd: number;
}

export interface Junction {
  readonly sequence: string;
  readonly aminoAcids: string;
  readonly productive: boolean | null;
  readonly queryStart: number | null;
  readonly queryEnd: number | null;
}

export interface AirrFields {
  readonly sequence: string;
  readonly vCigar: string;
  readonly dCigar: string;
  readonly jCigar: string;
  readonly cCigar: string;
  readonly sequenceAlignment: string;
  readonly germlineAlignment: string;
  readonly cdr1: string;
  readonly cdr2: string;
  readonly vIdentity: string;
  readonly jIdentity: string;
  readonly completeVdj: string;
}

export interface AnnotationResult {
  readonly engine: AnnotationEngine;
  readonly queryLength: number;
  readonly revComp: string;
  readonly vCall: GeneCall | null;
  readonly dCall: GeneCall | null;
  readonly jCall: GeneCall | null;
  readonly cCall: GeneCall | null;
  readonly junction: Junction | null;
  readonly airr: AirrFields;
  readonly warnings: readonly string[];
}

export interface AlgorithmProvenance {
  readonly id: string;
  readonly sourceBaselineVersion: string;
  readonly sourceBaselineCommit: string;
}

export interface CompatibilityProfileProvenance {
  readonly id: ProfileId;
  readonly revision: number;
}

export interface ReferenceProvenance {
  readonly kind: "pack" | "custom";
  readonly packId: ReferencePackId | null;
  readonly rawSha256: string;
}

export interface Trust4BaselineProvenance {
  readonly version: string;
  readonly commit: string;
}

export interface QualificationProvenance {
  readonly status: "qualified" | "unqualified";
  readonly evidenceId: string | null;
  readonly reason: string | null;
}

export interface AnnotationProvenance {
  readonly schema: "cdr3po.annotation-provenance/1";
  readonly cdr3poVersion: string;
  readonly algorithm: AlgorithmProvenance;
  readonly queryPreparationPolicy: string;
  readonly runtimeLimitPolicy: string;
  readonly compatibilityProfile: CompatibilityProfileProvenance | null;
  readonly reference: ReferenceProvenance;
  readonly trust4Baseline: Trust4BaselineProvenance | null;
  readonly qualification: QualificationProvenance;
}

export interface AnnotationRecord {
  readonly schema: "cdr3po.annotation/2";
  readonly result: AnnotationResult;
  readonly provenance: AnnotationProvenance;
}

export type QueryScopeEvidence =
  | { readonly kind: "unspecified" }
  | {
      readonly kind: "known";
      readonly organism: Organism;
      readonly locus?: ReceptorLocus;
    }
  | {
      readonly kind: "known";
      readonly organism?: Organism;
      readonly locus: ReceptorLocus;
    };

export interface AnnotationRequest {
  readonly sequence: string;
  readonly scope?: QueryScopeEvidence;
}
