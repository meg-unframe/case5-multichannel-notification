-- 案件5 マルチチャネル通知: 通知先に slack_review（確信度が低い「要確認」）を追加
--
-- 通知先と用途
--   slack        : 分類に対応する Slack チャンネルへの通常の通知
--   line_manager : 責任者の LINE への緊急通知（クレーム）
--   slack_review : 確信度が低い問い合わせの「要確認」通知（警告用チャンネル）
--   slack_alert  : 受信から一定時間たっても通知できていない・諦めた（dead）問い合わせの警告（警告用チャンネル）
--
-- notifications は (inquiry_id, channel) がユニークなので、
-- 「要確認」と「未通知の警告」を同じ通知先にすると、片方を送った後にもう片方が送れなくなる。そのため分ける。

alter table public.notifications drop constraint notifications_channel_check;

alter table public.notifications
  add constraint notifications_channel_check
  check (channel in ('slack', 'line_manager', 'slack_review', 'slack_alert'));
