# AppWorld 环境服务（agent 写的代码在这里执行）。不用官方镜像，从 pip 包自己构建，方便加固：
#   非 root 用户；根文件系统只读（compose 里 read_only），只有 /appworld/experiments 和 /tmp 可写（tmpfs）
#   题目数据从宿主机只读挂载到 /appworld/data，不打进镜像（数据许可要求不公开分发明文）
#   容器只连内部网络，出不了网；进程数、内存、CPU 有上限；cap 全部去掉（见 docker-compose.yml）
#   编译工具（gcc，psutil 在 arm 上要现编）只在构建阶段，不进最终镜像
# 一个容器同一时间只跑一道题，并发靠 compose 的 replicas。
# 启动的是 oa_server.py：官方环境服务原样，外加 /oa/changes（这一题改了哪些数据，和判分同一套比对）和 /oa/task（对话时换掉当前任务）。
FROM python:3.11-slim AS build
ARG APPWORLD_VERSION=0.1.3.post1
ENV PIP_NO_CACHE_DIR=1 APPWORLD_CACHE=/opt/appworld-cache
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev && rm -rf /var/lib/apt/lists/*
RUN python -m venv /opt/venv && /opt/venv/bin/pip install "appworld==${APPWORLD_VERSION}" \
 # 解开包里加密的测试代码（判分用），放在镜像里只读
 && mkdir -p /opt/appworld-cache && /opt/venv/bin/appworld install

FROM python:3.11-slim
ENV PYTHONDONTWRITEBYTECODE=1 PATH=/opt/venv/bin:$PATH \
    APPWORLD_ROOT=/appworld APPWORLD_CACHE=/opt/appworld-cache
COPY --from=build /opt/venv /opt/venv
COPY --from=build /opt/appworld-cache /opt/appworld-cache
COPY oa_server.py /opt/oa_server.py
RUN mkdir -p /appworld/data /appworld/experiments \
 && useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin appworld \
 && chown appworld /appworld/experiments
USER appworld
WORKDIR /appworld
EXPOSE 9000
HEALTHCHECK --interval=10s --timeout=3s --retries=12 CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:9000/')"
CMD ["python", "/opt/oa_server.py", "--port", "9000"]
