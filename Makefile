.PHONY: help init setup docker-data docker-index docker-doctor docker-test baseline-source baseline-install install crm-data crm-sync crm-index api web dev up build ps down logs sh test test-baseline typecheck doctor eval eval60 eval120 eval240 list

help:
	@echo "CRM Agent"
	@echo ""
	@echo "Docker 协作开发（无需本机 Node / Python）"
	@echo "  make dev               准备题库、快照，启动热重载；无密钥可浏览数据"
	@echo "  make init              仅在缺失时创建 .env"
	@echo "  make setup             准备数据并从 Salesforce 生成字段目录，之后运行 make dev"
	@echo "  make docker-index      重新从 Salesforce 获取字段目录"
	@echo "  make docker-doctor     检查运行中的 Agent 配置、数据与 Python 环境"
	@echo "  make docker-test       在 make dev 启动的容器中跑类型检查和测试"
	@echo "  make ps / make logs    查看容器状态 / 日志（可加 S=agent 或 S=web）"
	@echo "  make up / make down    启动编译版 / 停止并保留数据"
	@echo ""
	@echo "宿主机开发"
	@echo "  make baseline-install  拉取上游 SalesforceAIResearch/CRMArena (1bc73aa) 并安装 Python 依赖"
	@echo "  make crm-data          从 Hugging Face 下载 B2B & B2C 全量 4 个划分题库 (8,560 题) 与 Schema"
	@echo "  make crm-index         从 Salesforce 生成 Agent 提示词用的字段目录"
	@echo "  make crm-sync          从上游 local_data 构建本地只读数据浏览快照 (b2b.sqlite & b2c.sqlite)"
	@echo ""
	@echo "服务与测试"
	@echo "  make install           安装前后端 Node 依赖"
	@echo "  make api / make web    宿主机启动后端 (:8000) / 前端 (:3000)"
	@echo "  make doctor            自检模型配置、4 套官方题库、数据快照与 Python 基线契约"
	@echo "  make test              运行前后端类型检查、单元测试与 Python 基线契约测试"
	@echo ""
	@echo "评测"
	@echo "  make eval60 DOCKER=1                                   写入 Docker 评测面板和 Langfuse（需 obs）"
	@echo "  make eval60 / eval120 / eval240                       B2B 单轮，每类 5 / 10 / 20 题，120 包含 60"
	@echo "  make list                                             查看 4 个官方划分与 22 类任务分布"
	@echo "  make eval ORG=b2b L=1                                 跑 1 道 B2B 单轮真题"
	@echo "  make eval ORG=b2b CAT=lead_qualification L=5          按官方 task_category 评测"
	@echo "  make eval ORG=b2b INTERACTIVE=1 PER_CAT=1             多轮交互模式（每类抽 1 题 = 22 题）"
	@echo "  make eval ORG=b2b CAT=private_customer_information PRIVACY=1  开启 privacy_aware_prompt=True"
	@echo "  make eval60 BASELINE=1                                官方 ReAct 基线，用作对照"

COMPOSE ?= docker compose
COMPOSE_DEV = $(COMPOSE) -f docker-compose.yml -f docker-compose.dev.yml
RUN_AGENT = $(COMPOSE_DEV) run --rm --no-deps --build -T --user "$$(id -u):$$(id -g)" -e HOME=/tmp agent
# Use live TypeScript in dev and compiled JavaScript in the runtime image.
DOCKER_NODE = $(COMPOSE) exec -T agent sh -ec 'entry=$$1; shift; \
  if [ -f "src/$$entry.ts" ]; then exec node --import tsx "src/$$entry.ts" "$$@"; fi; \
  exec node "dist/$$entry.js" "$$@"' --
S ?=
ORG ?= b2b
SPLIT ?=
CAT ?= $(if $(filter-out 0,$(PER_CAT) $(L)),all,core12)
EVAL_MODE ?= aided
INTERACTIVE ?= 0
PRIVACY ?= 0
BASELINE ?= 0
PER_CAT ?= 0
L ?= 0
M ?=

UPSTREAM_REV := 1bc73aa312e88d73a98e8bce754557f352dfcba0
UPSTREAM_DIR := data/external/CRMArena
ifneq ($(wildcard $(CURDIR)/data/.react/bin/python),)
export CRM_PYTHON ?= $(CURDIR)/data/.react/bin/python
endif

init:
	@if [ ! -f .env ]; then cp .env.example .env && echo "已创建 .env，真实对话前请配置模型。"; fi

baseline-source:
	@if [ ! -d $(UPSTREAM_DIR)/.git ]; then \
	  git init $(UPSTREAM_DIR) && git -C $(UPSTREAM_DIR) remote add origin https://github.com/SalesforceAIResearch/CRMArena.git; \
	fi
	@if ! git -C $(UPSTREAM_DIR) rev-parse --verify -q HEAD >/dev/null; then \
	  git -C $(UPSTREAM_DIR) fetch --depth=1 origin $(UPSTREAM_REV) && \
	  GIT_LFS_SKIP_SMUDGE=1 git -C $(UPSTREAM_DIR) checkout --detach FETCH_HEAD; \
	fi
	@test "$$(git -C $(UPSTREAM_DIR) rev-parse HEAD)" = "$(UPSTREAM_REV)" && test -f $(UPSTREAM_DIR)/crm_sandbox/agents/chat_agent.py || \
	  { echo "请检查 $(UPSTREAM_DIR) 是否为完整的 $(UPSTREAM_REV) 版本。"; exit 1; }

baseline-install: baseline-source
	python3 -m venv data/.react
	data/.react/bin/python -m pip install -r agent/requirements-react.txt tenacity==9.0.0 openai==1.78.1

install:
	npm --prefix agent ci
	npm --prefix web ci

crm-data:
	python3 agent/scripts/crm_sync.py download data/crm

crm-sync: baseline-source crm-data
	python3 agent/scripts/crm_sync.py snapshot data/crm

api:
	npm --prefix agent run dev

web:
	npm --prefix web run dev -- --hostname 127.0.0.1 --port 3000

# Keep Salesforce access explicit. A fresh checkout can browse snapshots without credentials.
docker-data: init baseline-source
	@mkdir -p data/crm
	@for file in b2b_schema.json b2c_schema.json tasks_b2b.json tasks_b2b_interactive.json tasks_b2c.json tasks_b2c_interactive.json b2b.sqlite b2c.sqlite; do \
	  if [ ! -s "data/crm/$$file" ]; then \
	    $(RUN_AGENT) sh -ec 'python3 -B scripts/crm_sync.py download /data/crm && \
	      python3 -B scripts/crm_sync.py snapshot /data/crm && \
	      test -s /data/crm/b2b.sqlite && test -s /data/crm/b2c.sqlite' || exit 1; \
	    break; \
	  fi; \
	done

docker-index: docker-data
	$(RUN_AGENT) python3 -B scripts/crm_index.py /data/crm

setup: docker-index
	@echo "数据准备完成。运行 make dev 启动开发环境。"

dev: docker-data
	$(COMPOSE_DEV) up -d --build -V --wait
	@$(COMPOSE_DEV) ps

docker-doctor:
	$(DOCKER_NODE) doctor $(M)

docker-test:
	$(COMPOSE_DEV) exec -T web ./node_modules/.bin/tsc --noEmit --incremental false
	$(COMPOSE_DEV) exec -T agent npm run typecheck
	$(COMPOSE_DEV) exec -T agent python3 -B scripts/export_prompts.py --check
	$(COMPOSE_DEV) exec -T agent python3 -B scripts/test_tools.py
	$(COMPOSE_DEV) exec -T agent python3 -B scripts/test_baseline.py
	$(COMPOSE_DEV) exec -T agent python3 -B scripts/test_baseline.py --interactive
	$(COMPOSE_DEV) exec -T -e CRM_REDIS_URL= -e CRM_MODEL_RPM=0 agent npm test

up: docker-data
	$(COMPOSE) up -d --build

build:
	$(COMPOSE) build

ps:
	$(COMPOSE) ps

down:
	$(COMPOSE) down

logs:
	$(COMPOSE) logs -f --tail=200 $(S)

sh:
	$(COMPOSE) exec $(or $(S),agent) sh

test: typecheck test-baseline
	npm --prefix agent test

typecheck:
	npm --prefix agent run typecheck
	./web/node_modules/.bin/tsc -p web/tsconfig.json --noEmit

doctor:
	cd agent && npm run doctor -- $(M)

eval60 eval120 eval240:
	$(MAKE) eval CAT=core12 PER_CAT=$(if $(filter eval60,$@),5,$(if $(filter eval120,$@),10,20))

# The container shares Postgres and the Langfuse project used by the dashboard.
EVAL_CMD = $(if $(filter 1 true,$(DOCKER)),$(DOCKER_NODE) cli/eval,cd agent && npx tsx src/cli/eval.ts)
eval:
	$(EVAL_CMD) \
	  $(if $(SPLIT),--split $(SPLIT),--org_type $(ORG) $(if $(filter 1 true,$(INTERACTIVE)),--interactive,)) \
	  --task_category $(CAT) \
	  --agent_eval_mode $(EVAL_MODE) \
	  $(if $(filter 1 true,$(PRIVACY)),--privacy_aware_prompt,) \
	  $(if $(filter 1 true,$(BASELINE)),--harness crmarena-react,$(if $(HARNESS),--harness $(HARNESS),)) \
	  --per_category $(if $(and $(filter core12,$(CAT)),$(filter 0,$(PER_CAT))),5,$(PER_CAT)) \
	  --limit $(L) \
	  $(if $(TAG),--tag $(TAG),) $(if $(M),--model $(M),) $(if $(WITHOUT),--without $(WITHOUT),)

# Field catalog and knowledge articles used by the agent tools, read from Salesforce.
crm-index:
	$(or $(CRM_PYTHON),data/.react/bin/python) -B agent/scripts/crm_index.py data/crm

list:
	$(EVAL_CMD) --list

test-baseline: baseline-source
	$(or $(CRM_PYTHON),python3) -B agent/scripts/export_prompts.py --check
	$(or $(CRM_PYTHON),python3) -B agent/scripts/test_tools.py
	CRM_DATA="$(CURDIR)/data/crm" PYTHONPATH="$(CURDIR)/agent/scripts" $(or $(CRM_PYTHON),python3) -B agent/scripts/test_baseline.py
	CRM_DATA="$(CURDIR)/data/crm" PYTHONPATH="$(CURDIR)/agent/scripts" $(or $(CRM_PYTHON),python3) -B agent/scripts/test_baseline.py --interactive
