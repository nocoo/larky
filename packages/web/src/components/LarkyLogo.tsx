export function LarkyLogo({
	size = 24,
	inverted = false,
}: {
	size?: number
	inverted?: boolean
}) {
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 24 24"
			fill="none"
			aria-hidden="true"
			className="shrink-0"
		>
			<rect
				x="2"
				y="2"
				width="20"
				height="20"
				rx="5"
				className={inverted ? 'fill-basalt-primary-foreground/15' : 'fill-basalt-primary'}
			/>
			<path
				d="M7.5 16.5V7.5L12 12L16.5 7.5V16.5"
				stroke="currentColor"
				strokeWidth="2"
				strokeLinecap="round"
				strokeLinejoin="round"
				className="text-basalt-primary-foreground"
			/>
		</svg>
	)
}
