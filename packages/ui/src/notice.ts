export interface ScreenNotice {
  readonly text: string;
  readonly failed?: boolean;
  readonly detail?: string;
  readonly transient?: boolean;
}
