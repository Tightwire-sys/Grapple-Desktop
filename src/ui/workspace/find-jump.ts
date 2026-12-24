/** A search result waiting for its chat to load and scroll to the message. */
export interface FindJump {
  messageId: string;
  query: string;
  threadId: string;
  token: number;
}
