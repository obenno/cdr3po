# cdr3po native CLI (dry run)

Use the archive matching your operating system and CPU. No Rust, Pixi, Node.js
or npm installation is needed.

On Linux, run `uname -m` to choose `x86_64` or `arm64` (reported as `aarch64`).
Run `getconf GNU_LIBC_VERSION` to check for **glibc 2.27 or later**. The dry run
tests both commands in Ubuntu 18.04, 20.04, 22.04 and 24.04 and Rocky Linux 9
containers. These checks cover the system libraries; containers share the host
kernel. Use the example below to check your machine.

These experimental builds have no production signing or notarization.
For research use only. cdr3po is not validated for clinical diagnosis or treatment.

## Annotate one query

Supply your own combined FASTA with LF line endings and IMGT-style gene IDs.
The archive includes `references/manifest.json` for identification only.
It contains no reference packs. The manifest alone cannot run a verified profile.

To check the installation, run this synthetic example in a fresh extraction:

```bash
printf '>IGHV-port*01\nATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGT\n' > 'toy reference.fa'
./cdr3po --record ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGT 'toy reference.fa'
```

On Windows, run this equivalent in PowerShell:

```powershell
$query = 'ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGT'
[IO.File]::WriteAllText("$PWD/toy reference.fa", ">IGHV-port*01`n$query`n")
.\cdr3po.exe --record $query 'toy reference.fa'
```

The example uses the synthetic V segment from `tests/fixtures/trust4_port_toy.fa`
in the cdr3po source (MIT). Replace the query and file path with your own.
On success, `cdr3po` prints one JSON record to standard output and exits 0.
A short query may have no gene calls. Custom references always give
`provenance.qualification.reason` of `CUSTOM_REFERENCE`. An invalid input
such as an empty query produces a `cdr3po.error/1` JSON error on standard
error and exit status 1.

## Compare with existing TRUST4 output

If you have a TRUST4 AIRR TSV and the corresponding query FASTA in the same
order, compare each query independently using the same reference:

```bash
./compare-trust4 --mode singleton expected.tsv queries.fa 'my reference.fa'
```

On Windows use `.\compare-trust4.exe` with the same arguments.
Exit status 0 means all compared fields matched. A mismatch or input error
returns 1. See `LICENSE`, `LICENSES.md` and `NOTICE` for terms and credits.
