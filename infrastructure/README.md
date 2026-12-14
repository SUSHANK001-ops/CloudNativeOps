# infrastructure (Phase 2 placeholder)

Phase 1 intentionally provisions no cloud resources. This directory will hold the Terraform for AWS:

- VPC with private subnets for EKS nodes, RDS and ElastiCache
- EKS cluster and managed node groups (separate groups for API and worker workloads)
- RDS for PostgreSQL 16, one instance with two databases or two instances (see ADR 0002)
- ElastiCache for Redis with AOF-equivalent durability settings
- ECR repositories for the six images
- S3 bucket for task result artifacts (replacing `task_results.artifact` bytea)
- Secrets Manager entries for the values currently in `.env`
- IAM roles for service accounts (IRSA)

Nothing here is applied in Phase 1.
