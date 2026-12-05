---
name: bioinformatics-sequence-structure
description: Retrieve and analyze biological sequences, macromolecular structures, single-cell expression matrices, and biological pathways using NCBI Entrez, UniProt, RCSB PDB, AlphaFold DB, Reactome, Galaxy, Biopython, Scanpy, Bioconductor (R), and Nextflow while recording SHA-256 content hashes in the evidence ledger.
---

# Bioinformatics sequence and structure analysis

## Scope

- All external database connectors (`science_ncbi_*`, `science_uniprot_*`, `science_pdb_*`, `science_alphafold_*`, `science_reactome_*`, `science_galaxy_*`) are strictly read-only.
- Wet-lab instrument control and physical actuation are out of scope.

## Workflow

1. **Retrieve authoritative records.** Fetch sequences via `science_ncbi_sequence` or `science_uniprot_entry`, experimental structures via `science_pdb_entry` and `science_pdb_structure`, predicted models via `science_alphafold_prediction` and `science_alphafold_structure`, pathways via `science_reactome_pathway`, and Galaxy metadata via `science_galaxy_dataset`.
2. **Record content hashes as evidence.** Every connector returns a structured `evidence` source descriptor carrying the canonical SHA-256 `contentHash` (`sequenceHash` for FASTA/UniProt sequences and `structureHash` for mmCIF/PDB files). Record each descriptor with `evidence_add` before citing sequence lengths, motifs, resolutions, or active-site residues.
3. **Run reproducible analysis inside the pixi environment.**
   - Use **Biopython** for sequence parsing, alignment, GC content, and PDB/mmCIF coordinate inspection.
   - Use **Scanpy** for single-cell AnnData preprocessing, clustering, and marker gene discovery.
   - Use **Bioconductor (R)** (`Biostrings`, `SummarizedExperiment`, `DESeq2`) for differential expression and sequence statistics.
   - Use **Nextflow** for multi-step pipelines, keeping work caches under `/cache/nextflow`.
4. **Verify digests before reporting.** Run the `science-hash` verifier when transforming or re-reading local sequence or structure files to confirm the SHA-256 digest matches the ledger source.
5. **Report clearly.** State database accession, release/version, SHA-256 prefix, tool versions, and any caveats (for example predicted AlphaFold pLDDT confidence versus experimental diffraction resolution).
