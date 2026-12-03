/** 提醒投递端口：桌面端以后接系统通知，测试里用记录型实现。 */

export interface NotificationPayload {
  title: string;
  body: string;
  eventId?: string;
  reminderId?: string;
  important?: boolean;
}

export interface Notifier {
  deliver(payload: NotificationPayload): Promise<void>;
}

/** 丢弃通知；用于不想打扰的场景。 */
export class NullNotifier implements Notifier {
  async deliver(): Promise<void> {}
}

/** 记录通知；测试与调试用。 */
export class RecordingNotifier implements Notifier {
  readonly sent: NotificationPayload[] = [];

  async deliver(payload: NotificationPayload): Promise<void> {
    this.sent.push(payload);
  }
}
