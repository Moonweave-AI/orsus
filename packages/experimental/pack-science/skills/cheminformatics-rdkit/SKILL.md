---
name: cheminformatics-rdkit
description: Query ChEMBL and Reactome read-only, canonicalize SMILES and InChIKeys, compute physicochemical descriptors, fingerprints, and substructure matches with RDKit, and record SHA-256 structure hashes as evidence sources.
---

# Cheminformatics with RDKit and ChEMBL

## Scope

- Query small molecules and pathway targets read-only via `science_chembl_search`, `science_chembl_molecule`, and `science_reactome_search`.
- Never present in-silico predictions or descriptor filters as clinical or medical advice.

## Workflow

1. **Fetch and canonicalize compounds.** Retrieve candidate compounds with `science_chembl_molecule` or `science_chembl_search`. Verify `canonicalSmiles`, `standardInchiKey`, and `structureHash` from the returned `evidence` descriptor.
2. **Run RDKit inside the pixi environment.**
   - Parse every SMILES string with `Chem.MolFromSmiles` and reject invalid valences or failed sanitization explicitly.
   - Re-canonicalize (`Chem.MolToSmiles(mol, canonical=True)`) before hashing or comparing molecules across sources.
   - Compute reproducible descriptors (`MolWt`, `MolLogP`, `TPSA`, `NumHDonors`, `NumHAcceptors`, Morgan fingerprints, Tanimoto similarity) from deterministic scripts.
3. **Verify hashes and data invariants.** Record the ChEMBL `evidence` descriptor in `ctx.evidence` and run the `science-hash` verifier on canonical SMILES strings and the `data` verifier on output tables.
4. **Report structured outputs.** Include ChEMBL ID, canonical SMILES, InChIKey, SHA-256 digest, computed properties, and explicit model/filter limitations.
