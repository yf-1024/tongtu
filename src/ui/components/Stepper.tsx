/** 加减："− 值 +"。显示文字由调用方给（带单位） */
export function Stepper({
  text,
  onMinus,
  onPlus,
  minusDisabled,
  plusDisabled,
  disabled,
  title,
  minusLabel = '减少',
  plusLabel = '增加',
  forceHover,
}: {
  text: string;
  onMinus: () => void;
  onPlus: () => void;
  minusDisabled?: boolean;
  plusDisabled?: boolean;
  disabled?: boolean;
  title?: string;
  minusLabel?: string;
  plusLabel?: string;
  /** 规范页用：固定显示减号按钮的悬停样式 */
  forceHover?: boolean;
}) {
  return (
    <div className={disabled ? 'ui-stepper is-disabled' : 'ui-stepper'} title={title}>
      <button
        type="button"
        className={`ui-stepper-btn${forceHover ? ' is-hover' : ''}`}
        aria-label={minusLabel}
        disabled={disabled || minusDisabled}
        onClick={(e) => {
          e.currentTarget.blur();
          onMinus();
        }}
      >
        −
      </button>
      <span className="ui-stepper-value">{text}</span>
      <button
        type="button"
        className="ui-stepper-btn"
        aria-label={plusLabel}
        disabled={disabled || plusDisabled}
        onClick={(e) => {
          e.currentTarget.blur();
          onPlus();
        }}
      >
        +
      </button>
    </div>
  );
}
