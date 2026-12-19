# cdr3po for Linux x86-64 (dry run)

This experimental build runs on x86-64 Linux with glibc. It requires no Rust,
Pixi, Node.js or npm installation. No minimum glibc version has been established.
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

Exit status 0 means all compared fields matched. A mismatch or input error
returns 1. See `LICENSE`, `LICENSES.md` and `NOTICE` for terms and credits.
