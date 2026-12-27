export function BrandMark({
  className = "h-6 w-6",
}: {
  className?: string;
}) {
  return (
    <img
      src="/logo.png"
      alt=""
      aria-hidden="true"
      draggable={false}
      className={`${className} rounded-[22%] object-cover`}
    />
  );
}
