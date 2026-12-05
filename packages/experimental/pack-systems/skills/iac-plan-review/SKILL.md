---
name: iac-plan-review
description: Review an OpenTofu or Terraform JSON execution plan for destructive replacements, wide-open ingress rules, IAM wildcards, missing encryption, and missing required tags before human approval. Load when reviewing infrastructure-as-code changes or preparing a plan for apply.
---

# Infrastructure-as-code plan review

Verify every planned infrastructure change before anyone approves an apply.

## Produce and inspect the JSON plan

1. Run validation and planning in read-only mode inside the environment:
   - `tofu init -backend=false` (or with configured read-only backend) and `tofu validate`.
   - `tofu plan -out=tfplan.binary` followed by `tofu show -json tfplan.binary > tfplan.json` (or the equivalent `terraform` commands).
2. Run `systems_review_iac_plan` on the JSON plan text. Set `recordEvidence: true` when an evidence ledger is mounted and findings must enter the session record.

## Review checklist

1. **Destructive replacements and deletions.** Inspect every `delete` and `delete+create` replacement, especially on stateful resources (`aws_db_instance`, `aws_rds_cluster`, `aws_s3_bucket`, `aws_ebs_volume`, `aws_kms_key`, `aws_dynamodb_table`, managed SQL, storage accounts). Verify snapshots, backup retention, and zero-downtime migration steps.
2. **Network exposure.** Reject wide-open ingress (`0.0.0.0/0` or `::/0`) on administrative, database, or internal ports. Verify security group rules, firewall rules, and NSG rules scope CIDR ranges explicitly.
3. **IAM least privilege.** Reject `Allow` statements with wildcard `Action: "*"` or `Resource: "*"` and cluster-admin wildcard RBAC roles unless justified by a documented exception.
4. **Encryption at rest and in transit.** Verify storage volumes, buckets, databases, and tables enable encryption explicitly rather than relying on provider defaults.
5. **Resource tagging.** Confirm every taggable resource carries the required operational tags (such as `owner` and `env`) for cost attribution and incident ownership.

## Approval gate

- Planning (`tofu plan`, `terraform plan`, `tofu show`) and reviewing (`systems_review_iac_plan`) are read-only.
- Applying or destroying infrastructure (`tofu apply`, `terraform apply`, `tofu destroy`, `terraform destroy`) is classified as `deploy` and requires explicit human approval after presenting the review findings and blast radius.
