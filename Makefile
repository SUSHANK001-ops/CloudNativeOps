# Convenience wrappers. Every target maps to an npm script or a docker compose
# command, so Windows users without make can run those directly.

.PHONY: help env install build up down logs ps scale typecheck lint test test-infra-up test-infra-down smoke stack resilience clean

help:
	@grep -E '^[a-z-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  %-16s %s\n", $$1, $$2}'

env: ## Generate .env with random secrets
	npm run env:generate

install: ## Install workspace dependencies
	npm ci

build: ## Build all images
	docker compose build

up: ## Start the stack
	docker compose up -d

down: ## Stop the stack (keeps data)
	docker compose down

ps: ## Show service status
	docker compose ps

logs: ## Follow logs
	docker compose logs -f

scale: ## Run three worker replicas
	docker compose up -d --scale worker-service=3

typecheck: ## TypeScript checks for all workspaces
	npm run typecheck

lint: ## ESLint
	npm run lint

test-infra-up: ## Start disposable PostgreSQL/Redis for service tests
	npm run test:infra:up

test-infra-down:
	npm run test:infra:down

test: test-infra-up ## Unit and service integration tests
	npm test

smoke: ## End-to-end smoke test against the running stack
	npm run test:smoke

stack: ## Black-box stack tests against the running stack
	npm run test:stack

resilience: ## Scale, kill and drain workers against the running stack
	npm run test:resilience

clean: ## Stop the stack and DELETE all data volumes
	docker compose down -v
