# 测绘数据台

工程测绘队管理控制网与观测数据，沿导线核对待检与复测结果。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

验收（生产构建 + 本机 Chromium，视口 1280×800，关闭 HTTP 缓存，CPU 降速 6 倍；
两条签发链路全量功能检查，并按 24 / 16000 条校准台账两组各 5 次独立会话计量
RD-S33-A 确认耗时，大台账组中位值须不高于 100 ms）：

```bash
cd frontend
npm run build
npm run acceptance
```

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 控制点 | `cpoint` | 控制点 | 点名、等级、所在区域 |
| 水准路线 | `leveling` | 水准路线 | 起点点名、终点点名、测段长度 |
| 导线测站 | `traverse_st` | 导线测站 | 测站编号、仪器型号、观测日期 |
| GNSS基线 | `gnss` | GNSS基线 | 起点站名、终点站名、基线长度 |
| 全站仪读数 | `tsreading` | 全站仪读数 | 水平角、垂直角、斜距、项目、作业类型、作业单位 |
| 水准标石 | `benchmark` | 水准标石 | 标石编号、标石类型、埋设日期 |
| 测量标志 | `monument` | 测量标志 | 标志类型、所在地点、保管人 |
| 平差计算 | `adjustment` | 平差计算 | 计算方案、自由度数、验后中误差 |
| 坐标转换 | `transform` | 坐标转换 | 源坐标系、目标坐标系、转换参数 |
| 误差预算 | `errorbudget` | 误差预算 | 预算项目、容许误差、实测误差 |
| 仪器校准 | `calibration` | 仪器校准 | 仪器编号、校准项目、校准日期 |
| 外协领用 | `calaloan` | 外协领用申请 | 申请编号、授权编号、校准依据、证明版次、可领用名册、实签名单 |
| 观测组 | `observset` | 观测组 | 组名、观测员、记录员 |
| 网平差 | `networkadj` | 网平差 | 网名、起算数据、平差方法 |
| 基准定义 | `datum` | 基准定义 | 基准名称、椭球参数、投影方式 |
| 投影参数 | `projection` | 投影参数 | 投影名称、中央子午线、投影面高程 |
| 外业草图 | `sketchbook` | 外业草图 | 草图名称、测区名称、绘制日期 |
| 质量检查 | `qacheck` | 质量检查 | 检查项、检查结论、检查日期 |
| 数据交付 | `datapack` | 数据交付 | 交付内容、接收单位、交付日期 |

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 每个模块各占一个 localStorage 键（`survey-station:entries:<模块>`），写某个模块只序列化
  该模块自己的记录；旧版合并键 `survey-station:entries` 首次读取时自动拆分迁移。
  想回到初始数据：清掉这些键，或调用 `resetModule(模块)`。

## 外协领用

- 页首选择「当前操作人」（存在 `survey-station:actor`），签发与确认都按这个具名身份办理，
  也可用 `?actor=姓名` 进入。
- 校准原件归属仪器室；仪器室负责人只能从**已确认**原件签发，依据与版次精确对应
  （另一合同的 CAL-S33-X V3 不能代替 CAL-S33 V2）。
- 授权（如 AU-S33）列的是可签发上限；实际持用以签出的具名凭据（实签名单）为准。
  一张申请可只签给申请人，也可同时签给全体具名人员；重复提交同一次签发只记一次，
  历史签发保留原归属和范围。
- 外协读数的「确认记录」由实签凭据决定：操作人须为原单负责人，且凭据的项目、作业单位、
  作业范围逐项对应；跨单位、名册之外与斜距等范围外作业一律拒绝。办理结果
  （复核凭据、实际复核人、凭据名单、证明版次）落回全站仪读数台账，重开原单可核对。
