.PHONY: help appworld-data appworld-local groundtruth dev up build ps down logs sh test typecheck eval doctor

help:
	@echo "komo · 常用命令"
	@echo ""
	@echo "准备"
	@echo "  make appworld-data   装 AppWorld（uv 建 venv）并下载数据到 data/external/appworld（不进 git）"
	@echo "  make appworld-local  本机起 4 个环境服务（9101–9104），宿主机上跑评测用"
	@echo "  make groundtruth     不调模型：用标准解法跑 train + dev，确认沙盒和判分链路（需要环境服务）"
	@echo ""
	@echo "开发 / 运行"
	@echo "  make dev           全栈 + 源码挂载 + 热重载"
	@echo "  make up            生产镜像起全栈"
	@echo "  make logs / sh     日志（S=服务名）/ 进容器"
	@echo "  make test          agent 单元测试（容器内 node --test）"
	@echo "  make typecheck     web 与 agent 类型检查"
	@echo "  make doctor        自检：模型连通 + 一轮工具调用（M=模型 id）"
	@echo "  make down          停止并删除容器"
	@echo ""
	@echo "评测（在 agent 容器里跑，结果写进 Postgres，网页“评测”页可看）"
	@echo "  make eval SPLIT=dev N=15 M= A=   跑题 + AppWorld 单元测试判分（N 抽几道，0 = 全部；M 模型 id；A 执行 Agent 变体）"

COMPOSE ?= docker compose
COMPOSE_DEV = $(COMPOSE) -f docker-compose.yml -f docker-compose.dev.yml
S ?=
SPLIT ?= dev
N ?= 0
M ?=
A ?=
AW = data/external/appworld
LOCAL_ENVS ?= http://localhost:9101,http://localhost:9102,http://localhost:9103,http://localhost:9104

# ---------- 准备 ----------
agent/node_modules:
	cd agent && npm ci

appworld-data:
	mkdir -p $(AW)
	cd $(AW) && uv venv --python 3.11 .venv && uv pip install --python .venv/bin/python appworld==0.1.3.post1
	printf 'export APPWORLD_ROOT=%s\nexport APPWORLD_CACHE=%s/.cache\n' "$(CURDIR)/$(AW)" "$(CURDIR)/$(AW)" > $(AW)/env.sh
	cd $(AW) && . ./env.sh && .venv/bin/appworld install && .venv/bin/appworld download data --root .

appworld-local:
	cd $(AW) && . ./env.sh && for p in 9101 9102 9103 9104; do .venv/bin/appworld serve environment --port $$p --no-show-usage & done; wait

groundtruth: agent/node_modules
	cd agent && APPWORLD_URLS=$${APPWORLD_URLS:-$(LOCAL_ENVS)} npm run groundtruth -- --split train,dev

# ---------- 开发 / 运行 ----------
dev:
	$(COMPOSE_DEV) up -d --build -V

up:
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

test:
	$(COMPOSE_DEV) run --rm --no-deps agent npm test

typecheck:
	$(COMPOSE_DEV) run --rm --no-deps web npx tsc --noEmit
	$(COMPOSE_DEV) run --rm --no-deps agent npm run typecheck

doctor:
	$(COMPOSE_DEV) run --rm --no-deps agent npm run doctor -- $(M)

# ---------- 评测 ----------
eval:
	$(COMPOSE) exec agent node dist/cli/eval.js --split $(SPLIT) --sample $(N) $(if $(M),--model $(M),) $(if $(A),--agent $(A),)
