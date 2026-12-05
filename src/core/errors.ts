/** 领域错误：带稳定的 code，方便上层转成提示或 HTTP 状态码。 */
export type DomainErrorCode =
  | "VALIDATION"
  | "NOT_FOUND"
  | "CONFLICT"
  | "DELETED"
  | "PAYLOAD_TOO_LARGE"
  | "METHOD_NOT_ALLOWED";

export class DomainError extends Error {
  readonly code: DomainErrorCode;

  constructor(code: DomainErrorCode, message: string) {
    super(message);
    this.name = "DomainError";
    this.code = code;
  }
}
