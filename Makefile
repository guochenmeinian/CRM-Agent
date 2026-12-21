.PHONY: baseline-source baseline-install help install crm-data crm-sync list api web dev up build ps down logs sh test typecheck eval doctor test-baseline

help:
	@echo "CRMArena-Pro LangGraph Agent"
	@echo ""
	@echo "数据与上游环境准备"
	@echo "  make baseline-install  拉取上游 SalesforceAIResearch/CRMArena (1bc73aa) 并安装 Python 依赖"
	@echo "  make crm-data          从 Hugging Face 下载 B2B & B2C 全量 4 个划分题库 (8,560 题) 与 Schema"
	@echo "  make crm-sync          从上游 local_data 构建本地只读数据浏览快照 (b2b.sqlite & b2c.sqlite)"
	@echo ""
	@echo "服务与测试"
	@echo "  make install           安装前后端 Node 依赖"
	@echo "  make api / make web    宿主机启动后端 (:8000) / 前端 (:3000)"
	@echo "  make dev               Docker 全栈热重载"
	@echo "  make up / make down    Docker 镜像起停全栈"
	@echo "  make doctor            自检模型配置、4 套官方题库、数据快照与 Python 基线契约"
	@echo "  make test              运行前后端类型检查、单元测试与 Python 基线契约测试"
	@echo ""
	@echo "LangGraph ReAct 评测"
	@echo "  make eval36 DOCKER=1                                   写入 Docker 评测面板和 Langfuse（需 obs）"
	@echo "  make eval36 / make eval120                            固定 12 类，每类 3 / 10 题"
	@echo "  make list                                             查看 4 个官方划分与 22 类任务分布"
	@echo "  make eval ORG=b2b L=1                                 跑 1 道 B2B 单轮真题"
	@echo "  make eval ORG=b2b CAT=lead_qualification L=5          按官方 task_category 评测"
	@echo "  make eval ORG=b2b INTERACTIVE=1 PER_CAT=1             多轮交互模式（每类抽 1 题 = 22 题）"
	@echo "  make eval ORG=b2b CAT=private_customer_information PRIVACY=1  开启 privacy_aware_prompt=True"
	@echo "  make eval36 EXT=1                                     开启扩展工具（默认关闭 = 官方 baseline）"

COMPOSE ?= docker compose
COMPOSE_DEV = $(COMPOSE) -f docker-compose.yml -f docker-compose.dev.yml
S ?=
ORG ?= b2b
SPLIT ?=
CAT ?= $(if $(filter-out 0,$(PER_CAT) $(L)),all,core12)
EVAL_MODE ?= aided
INTERACTIVE ?= 0
PRIVACY ?= 0
EXT ?= 0
PER_CAT ?= 0
L ?= 0
M ?=

UPSTREAM_REV := 1bc73aa312e88d73a98e8bce754557f352dfcba0
UPSTREAM_DIR := data/external/CRMArena
ifneq ($(wildcard $(CURDIR)/data/.react/bin/python),)
export CRM_PYTHON ?= $(CURDIR)/data/.react/bin/python
endif

baseline-source:
	@if [ ! -d $(UPSTREAM_DIR)/.git ]; then \
	  git init $(UPSTREAM_DIR) && git -C $(UPSTREAM_DIR) remote add origin https://github.com/SalesforceAIResearch/CRMArena.git && git -C $(UPSTREAM_DIR) fetch --depth=1 origin $(UPSTREAM_REV) && \
	  GIT_LFS_SKIP_SMUDGE=1 git -C $(UPSTREAM_DIR) checkout --detach FETCH_HEAD; \
	fi
	@test "$$(git -C $(UPSTREAM_DIR) rev-parse HEAD)" = "$(UPSTREAM_REV)" && test -f $(UPSTREAM_DIR)/crm_sandbox/agents/chat_agent.py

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

dev: baseline-source
	$(COMPOSE_DEV) up -d --build -V

up: baseline-source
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

test: typecheck
	npm --prefix agent test
	CRM_DATA="$(CURDIR)/data/crm" PYTHONPATH="$(CURDIR)/agent/scripts" $(or $(CRM_PYTHON),python3) -B agent/scripts/test_baseline.py
	CRM_DATA="$(CURDIR)/data/crm" PYTHONPATH="$(CURDIR)/agent/scripts" $(or $(CRM_PYTHON),python3) -B agent/scripts/test_baseline.py --interactive

typecheck:
	npm --prefix agent run typecheck
	./web/node_modules/.bin/tsc -p web/tsconfig.json --noEmit

doctor:
	cd agent && npm run doctor -- $(M)

.PHONY: eval36 eval120
eval36 eval120:
	$(MAKE) eval CAT=core12 PER_CAT=$(if $(filter eval36,$@),3,10)

# The container shares Postgres and the Langfuse project used by the dashboard.
EVAL_CMD = $(if $(filter 1 true,$(DOCKER)),$(COMPOSE) exec -T agent node dist/cli/eval.js,cd agent && npx tsx src/cli/eval.ts)
eval:
	$(EVAL_CMD) \
	  $(if $(SPLIT),--split $(SPLIT),--org_type $(ORG) $(if $(filter 1 true,$(INTERACTIVE)),--interactive,)) \
	  --task_category $(CAT) \
	  --agent_eval_mode $(EVAL_MODE) \
	  $(if $(filter 1 true,$(PRIVACY)),--privacy_aware_prompt,) \
	  $(if $(filter 1 true,$(EXT)),--extensions,) \
	  --per_category $(if $(and $(filter core12,$(CAT)),$(filter 0,$(PER_CAT))),3,$(PER_CAT)) \
	  --limit $(L) \
	  $(if $(TAG),--tag $(TAG),) $(if $(M),--model $(M),)

list:
	cd agent && npx tsx src/cli/eval.ts --list

test-baseline: baseline-source
	CRM_DATA="$(CURDIR)/data/crm" PYTHONPATH="$(CURDIR)/agent/scripts" $(or $(CRM_PYTHON),python3) -B agent/scripts/test_baseline.py
	CRM_DATA="$(CURDIR)/data/crm" PYTHONPATH="$(CURDIR)/agent/scripts" $(or $(CRM_PYTHON),python3) -B agent/scripts/test_baseline.py --interactive
