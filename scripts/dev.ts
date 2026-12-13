const children = [
	Bun.spawn(['bun', '--watch', 'packages/server/src/main.ts'], {
		stdio: ['inherit', 'inherit', 'inherit'],
		env: {
			...process.env,
			HOST: process.env.HOST ?? '127.0.0.1',
			PORT: process.env.PORT ?? '37071',
		},
	}),
	Bun.spawn(['bun', 'run', '--cwd', 'packages/web', 'dev'], {
		stdio: ['inherit', 'inherit', 'inherit'],
	}),
]

const shutdown = () => {
	for (const proc of children) {
		proc.kill()
	}
	process.exit(0)
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

await Promise.race(children.map((proc) => proc.exited))
shutdown()

export {}
