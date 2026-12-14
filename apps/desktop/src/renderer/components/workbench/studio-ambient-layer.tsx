export function StudioAmbientLayer() {
  return (
    <div className="studio-ambient pointer-events-none" aria-hidden="true">
      <div className="studio-ambient-softbox" />
      <div className="studio-ambient-vignette" />
      <div className="studio-ambient-grain" />
    </div>
  );
}
