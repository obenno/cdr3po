import type { DirectAnnotator } from "./direct.js";
import type {
  ResultBinding,
  RuntimeValidationContract
} from "./record-validation.js";

interface DirectInternalAccess {
  readonly enableResultBindings: () => void;
  readonly takeResultBinding: () => ResultBinding;
  readonly runtimeValidation: () => RuntimeValidationContract;
}

const accessByAnnotator = new WeakMap<DirectAnnotator, DirectInternalAccess>();

export function registerDirectInternalAccess(
  annotator: DirectAnnotator,
  access: DirectInternalAccess
): void {
  accessByAnnotator.set(annotator, access);
}

export function unregisterDirectInternalAccess(annotator: DirectAnnotator): void {
  accessByAnnotator.delete(annotator);
}

export function enableInternalResultBindings(annotator: DirectAnnotator): void {
  internalAccess(annotator).enableResultBindings();
}

export function takeInternalResultBinding(annotator: DirectAnnotator): ResultBinding {
  return internalAccess(annotator).takeResultBinding();
}

export function internalRuntimeValidation(annotator: DirectAnnotator): RuntimeValidationContract {
  return internalAccess(annotator).runtimeValidation();
}

function internalAccess(annotator: DirectAnnotator): DirectInternalAccess {
  const access = accessByAnnotator.get(annotator);
  if (access === undefined) throw new Error("direct annotator internal access is unavailable");
  return access;
}
