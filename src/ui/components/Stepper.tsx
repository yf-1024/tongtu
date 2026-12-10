/** 加减："− 值 +"。显示文字由调用方给（带单位） */
export function Stepper({
  text,
  onMinus,
  onPlus,
  minusDisabled,
  plusDisabled,
  disabled,
  title,
  forceHover,
}: {
  text: string;
  onMinus: () => void;
  onPlus: () => void;
  minusDisabled?: boolean;
  plusDisabled?: boolean;
  disabled?: boolean;
  title?: string;
  /** 规范页用：固定显示减号按钮的悬停样式 */
  forceHover?: boolean;
}) {
  return (
    <div className={disabled ? 'ui-stepper is-disabled' : 'ui-stepper'} title={title}>
      <button type="button" className={`ui-stepper-btn${forceHover ? ' is-hover' : ''}`} aria-label="减少" disabled={disabled || minusDisabled} onClick={onMinus}>
        −
      </button>
      <span className="ui-stepper-value">{text}</span>
      <button type="button" className="ui-stepper-btn" aria-label="增加" disabled={disabled || plusDisabled} onClick={onPlus}>
        +
      </button>
    </div>
  );
}
