.PHONY: install demo crm-data crm-import api web test build up down
install:
	npm --prefix agent ci
	npm --prefix web ci

demo:
	python3 agent/crm.py data/crm/demo.sqlite build

crm-data:
	@mkdir -p data/crm
	@set -e; for name in b2b_schema tasks_b2b tasks_b2b_interactive; do \
	  dest=data/crm/$$name.json; \
	  curl -fsSL --retry 2 "https://huggingface.co/datasets/Salesforce/CRMArenaPro/resolve/main/$$name.json" -o "$$dest.part"; \
	  python3 -c 'import json,sys; rows=json.load(open(sys.argv[1])); assert isinstance(rows,list) and rows; print(sys.argv[1],len(rows))' "$$dest.part"; \
	  mv "$$dest.part" "$$dest"; \
	done

crm-import:
	python3 agent/crm.py data/crm/b2b.sqlite build data/crm/records.json

api: demo
	npm --prefix agent run dev

web:
	npm --prefix web run dev -- --hostname 127.0.0.1

test:
	npm --prefix agent run typecheck
	npm --prefix agent test

build:
	npm --prefix agent run build
	npm --prefix web run build

up: demo
	docker compose up -d --build

down:
	docker compose down

.PHONY: smoke
smoke: demo
	npm --prefix agent run build
	cd agent && node test/smoke.mjs
