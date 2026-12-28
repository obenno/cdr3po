# cdr3po native CLI

The archive contains `cdr3po` (with `human-bcr@1` and `mouse-bcr@1` embedded)
and `compare-trust4`. Both run without installing Rust, Pixi, Node.js or npm.

On Linux, run `uname -m` to choose `x86_64` or `arm64` (reported as `aarch64`).
Run `getconf GNU_LIBC_VERSION` to check for **glibc 2.27 or later**. The workflow
tests both commands in Ubuntu 18.04, 20.04, 22.04 and 24.04 and Rocky Linux 9
containers. These checks cover the system libraries; containers share the host
kernel. Use the example below to check your machine.

The binaries have no production code signature or notarization. The checksum
checks file integrity. Follow your organization's software trust policy.
For research use only. cdr3po is not validated for clinical diagnosis or treatment.

## Verify the download

Download the archive for your operating system and CPU and `SHA256SUMS`
from the same GitHub release. Run `sha256sum` on Linux, `shasum -a 256` on
macOS or `Get-FileHash -Algorithm SHA256` in PowerShell, followed by the
archive filename. Stop if the digest differs from the entry for that filename.
Extract the archive and place `cdr3po` and `compare-trust4` on your `PATH`
(for example, in `~/.local/bin` or `/usr/local/bin`), then check
`cdr3po --version` against the tag. Retain `LICENSE`, `LICENSES.md` and
`NOTICE` alongside the binaries.

## Annotate one query

Run built-in profiles directly from any working directory:

```bash
cdr3po --profile human-bcr CAGGTGCAGCTGGTGGAGTCTGGG
```

Expect `result.vCall.id` to be `IGHV3-11*01` and `provenance.reference.packId`
to be `human-bcr@1`. Run `cdr3po --help` to list all options.

To check custom combined FASTA input (LF line endings and IMGT-style gene IDs),
run this synthetic example:

```bash
printf '>IGHV-port*01\nATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGT\n' > 'toy reference.fa'
cdr3po --record ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGT 'toy reference.fa'
```

On Windows, run this equivalent in PowerShell:

```powershell
$query = 'ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGT'
[IO.File]::WriteAllText("$PWD/toy reference.fa", ">IGHV-port*01`n$query`n")
cdr3po --record $query 'toy reference.fa'
```

The example uses the synthetic V segment from `tests/fixtures/trust4_port_toy.fa`
in the cdr3po source (MIT). Replace the query and file path with your own.
On success, `cdr3po` prints one `cdr3po.annotation/3` JSON record to standard
output and exits 0. A short query may have no gene calls. For this custom
FASTA, `provenance.reference.kind` is `"custom"`, `packId` is `null` and
`rawSha256` identifies the exact file bytes. Without `--record`, positional
FASTA commands return the legacy `cdr3po.annotation/1` result. An invalid input
such as an empty query produces a `cdr3po.error/1` JSON error on standard
error and exit status 1.

## Select a reference

- For a plain FASTA, `cdr3po --reference 'toy reference.fa' 'ac gt?'` returns a full record.
- For your own gzip packs and `manifest.json`, use `--references-dir DIR`. Supply `--pack-id ID` if the manifest lists multiple packs. The CLI treats these as custom references.
- For `--profile human-bcr` or `--profile mouse-bcr`, `cdr3po` uses its embedded reference packs by default. To override them, set `CDR3PO_REFERENCES_DIR` or pass `--reference-pack` and `--manifest`. The CLI never downloads missing files.

## Compare with existing TRUST4 output

If you have a TRUST4 AIRR TSV and the corresponding query FASTA in the same
order, compare each query independently using the same reference:

```bash
compare-trust4 --mode singleton expected.tsv queries.fa 'my reference.fa'
```

Exit status 0 means all compared fields matched. A mismatch or input error
returns 1. Release qualification checks software agreement with TRUST4. You
assess sequence quality, choose the reference and interpret the calls.
See `LICENSE`, `LICENSES.md` and `NOTICE` for terms and credits.
