/** Small running indicator. Its parent supplies the count or accessible status. */
export function FlowSignal() {
  return (
    <span className="flow-signal" aria-hidden>
      <i />
      <i />
      <i />
    </span>
  );
}
