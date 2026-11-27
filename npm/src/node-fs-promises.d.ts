declare module "node:fs/promises" {
  export function readFile(path: URL): Promise<Uint8Array>;
  export function open(path: URL, flags: "r"): Promise<{
    read(options: {
      buffer: Uint8Array;
      offset: number;
      length: number;
      position: null;
    }): Promise<{ bytesRead: number; buffer: Uint8Array }>;
    close(): Promise<void>;
  }>;
}
