export function LarkyLogo({ size = 24 }: { size?: number }) {
	return (
		<img
			src="/admin/logo.png"
			alt=""
			width={size}
			height={size}
			aria-hidden="true"
			className="shrink-0 object-contain"
		/>
	)
}
