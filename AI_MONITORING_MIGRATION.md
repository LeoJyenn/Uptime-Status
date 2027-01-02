# AI channel monitoring upgrade / AI 渠道监控升级

## Configuration ownership / 配置归属

Channel editing is the single source of truth for the health-check interval, monitoring enablement and public visibility. Existing models and models added manually, by import or by automatic discovery inherit these settings dynamically. There is no per-model override.

渠道编辑统一管理健康检查间隔、启用监控和公开展示。现有模型，以及以后手动新增、批量导入、自动同步的模型，动态继承渠道设置，不提供模型级覆盖。

- New channels default to **300 seconds**, **monitoring enabled**, **private**. Presets remain 1/5/15/30 minutes and 1 hour; custom intervals accept integer seconds from 60 through 86400.
- 新建渠道默认 **300 秒、启用监控、不公开**；保留 1/5/15/30 分钟、1 小时预设及 60～86400 整数秒自定义输入。
- Monitoring and visibility are independent. A paused public model with scheduled-check history remains visible, marked paused. Disabling public visibility hides its public detail and history endpoints too.
- 启用监控与公开展示独立。暂停但公开的模型，如已有周期检查历史，仍公开展示并标记暂停；关闭公开展示同时隐藏公开详情和历史接口。
- Requests, check types, expectations, timeouts and prices remain model-specific. A model timeout must be shorter than the inherited interval. Shortening a channel interval is rejected if any existing timeout would violate this rule.
- 请求、检查类型、预期结果、超时、价格仍按模型设置。超时须小于继承的检查间隔；缩短渠道间隔时，如已有模型超时不满足该条件，保存会被拒绝。
- Notification settings remain channel-level. Model-list synchronization timing is not the health-check interval and is not reconfigured by this change.
- 通知配置原已在渠道级，继续保留；模型列表自动同步周期不是健康检查间隔，本次不迁移该周期。

## Upgrade existing installations / 升级已有实例

**Back up the database before upgrading.** Back up both schema and data, including runtime/history tables or documents. Use the normal deployment/migration path for your backend; do not manually overwrite model columns to imitate inheritance.

**升级前备份数据库结构和数据**，包括运行时、历史表或文档。按所用后端的正常部署与迁移流程升级，不要手动覆盖模型字段来模拟继承。

1. If all models in a channel have identical interval, enabled and public values, the upgrade adopts that triple automatically. Empty channels use the new-channel defaults.
2. If any of these values differ, the channel is marked **pending confirmation**. Existing models retain their previous effective behavior until confirmation. The editor shows the differences and requires explicit confirmation before applying the chosen channel settings to all existing and future models.
3. Review enabled/public switches carefully: confirming an enabled or public channel applies that choice to every model in it. Newly added models in an unconfirmed channel stay disabled and private, with the longest legacy interval, rather than silently activating or publishing them.
4. No model recreation is required. Changing these channel settings preserves model observations, availability aggregates and recent history. Saving does not perform a paid model test. Resuming monitoring schedules future work rather than replaying missed intervals; existing provider backoff is retained.

1. 同一渠道全部模型的间隔、启用、公开值均一致时，自动采用这一组设置；空渠道采用新建默认值。
2. 任一项不一致时，渠道标记为 **待确认**。确认前，已有模型保留原有效行为；渠道编辑显示差异，并要求明确确认后，才将所选设置统一应用于当前及未来模型。
3. 确认前请仔细核对启用和公开开关：确认后的设置覆盖整个渠道。待确认渠道中新加的模型使用最长旧间隔，保持暂停且不公开，避免意外启用或曝光。
4. 不需要重建模型。渠道配置变化保留检测结果、可用率汇总和近期历史；保存不额外触发付费模型测试；恢复后只安排未来检查，不补跑暂停期间的检查，并保留上游退避。

Legacy model monitoring fields remain stored solely to support the unconfirmed upgrade state. They are not a supported model-level configuration interface after the channel has been confirmed. Do not roll back only the application while continuing to use the upgraded database: old code could read stale model fields. A rollback requires a coordinated application/database restore from backup.

旧模型监控字段仅为未确认升级状态保留；渠道确认后，它们不再是模型级配置入口。不要只回退程序却继续使用升级后的数据库，旧代码可能读取过时的模型字段；回退须协调恢复程序和升级前数据库备份。

## API clients / API 客户端

Send `intervalSec`, `enabled` and `isPublic` on channel create/update requests, not on model writes. Omitted channel fields preserve the current value on update. An unconfirmed channel exposes `monitoringMigration` with `modelCount`, `intervals`, `enabledCount` and `publicCount`. To unify it, submit all three monitoring fields together with `confirmMonitoringMigration: true` and the latest channel `revision`.

API 客户端应在渠道创建/更新中提交 `intervalSec`、`enabled`、`isPublic`，不再通过模型写入修改。渠道更新省略字段时保留原值。待确认渠道返回 `monitoringMigration`，包含模型数、间隔列表、已启用数、已公开数；统一时必须一并提交三项设置、`confirmMonitoringMigration: true` 和最新渠道 `revision`。

Model responses may still expose the three inherited fields for read-only compatibility. Legacy clients submitting them on model writes cannot override the channel. Refresh channel/model data after a channel update and handle revision conflicts by loading the latest configuration before retrying.

模型响应仍可能包含这三个只读继承字段；旧客户端在模型写入中携带这些字段不能覆盖渠道。渠道保存后刷新渠道与模型数据；遇到修订冲突时，先重新读取最新配置再重试。
