import type { CallerProjectIdentity } from '@larky/shared'
import { Badge } from '@nocoo/basalt/components/badge'
import { BookOpen, Box, ExternalLink, Globe } from '@nocoo/basalt/icons'
import { useEffect, useState } from 'react'
import {
	cachedCallerProject,
	loadCallerProject,
	normalizeCallerKey,
} from '../viewmodels/project-identity.state.ts'

export function useCallerProject(owner: string | null | undefined): CallerProjectIdentity | null {
	const key = owner ? (normalizeCallerKey(owner) ?? '') : ''
	const [state, setState] = useState<{ key: string; project: CallerProjectIdentity | null }>(() => {
		const cached = key ? cachedCallerProject(key) : { hit: true as const, project: null }
		return { key, project: cached.hit ? cached.project : null }
	})

	useEffect(() => {
		if (!key) return
		const cached = cachedCallerProject(key)
		if (cached.hit) {
			setState({ key, project: cached.project })
			return
		}
		let active = true
		void loadCallerProject(key).then((project) => {
			if (active) setState({ key, project })
		})
		return () => {
			active = false
		}
	}, [key])

	if (!key) return null
	if (state.key === key) return state.project
	const cached = cachedCallerProject(key)
	return cached.hit ? cached.project : null
}

export function CallerProjectMark({
	project,
	size = 20,
}: {
	project: CallerProjectIdentity | null
	size?: number
}) {
	const source = project
		? size >= 48
			? project.icons.large
			: size <= 24
				? project.navigationIcon
				: project.icons.small
		: undefined
	const [failedSrc, setFailedSrc] = useState<string | undefined>()
	const src = source && source !== failedSrc ? source : undefined

	if (src) {
		return (
			<img
				src={src}
				alt=""
				width={size}
				height={size}
				aria-hidden="true"
				loading="lazy"
				decoding="async"
				className="shrink-0 rounded-basalt-sm object-contain"
				style={{ width: size, height: size }}
				onError={() => setFailedSrc(src)}
			/>
		)
	}

	return (
		<Box
			aria-hidden="true"
			width={size}
			height={size}
			className="shrink-0 text-basalt-muted-foreground"
			strokeWidth={1.6}
		/>
	)
}

export function CallerProjectLinks({ project }: { project: CallerProjectIdentity }) {
	const links = [
		{ href: project.github, label: 'GitHub', icon: ExternalLink },
		project.website ? { href: project.website, label: 'Website', icon: Globe } : null,
		{ href: project.url, label: 'Hexly Project', icon: BookOpen },
	].filter(
		(item): item is { href: string; label: string; icon: typeof ExternalLink } => item !== null,
	)

	return (
		<span className="inline-flex shrink-0 items-center gap-1">
			{links.map(({ href, label, icon: Icon }) => (
				<a
					key={label}
					href={href}
					target="_blank"
					rel="noreferrer"
					aria-label={`${project.title} · ${label}`}
					title={`${project.title} · ${label}`}
					className="inline-flex size-5 items-center justify-center rounded-basalt-sm text-basalt-muted-foreground transition-colors hover:bg-basalt-secondary hover:text-basalt-foreground"
				>
					<Icon aria-hidden="true" className="size-3.5" strokeWidth={1.6} />
				</a>
			))}
		</span>
	)
}

export function CallerBadge({
	owner,
	size = 18,
}: {
	owner: string
	size?: number
}) {
	const project = useCallerProject(owner)
	const tooltip = project
		? `${project.title}${project.description ? ` · ${project.description}` : ''}`
		: owner

	return (
		<span
			className="inline-flex min-w-0 max-w-full items-center gap-basalt-space-sm align-middle"
			title={tooltip}
		>
			<CallerProjectMark project={project} size={size} />
			<span className="truncate font-medium text-basalt-foreground">
				{project ? project.title : owner}
			</span>
		</span>
	)
}

export function CallerRichIdentity({
	owner,
	subtitle,
	size = 28,
	showDescription = true,
	showLinks = true,
}: {
	owner: string
	subtitle?: string
	size?: number
	showDescription?: boolean
	showLinks?: boolean
}) {
	const project = useCallerProject(owner)
	const description = showDescription ? project?.description || subtitle : subtitle
	const showSlug = Boolean(project && project.title.toLowerCase() !== owner.toLowerCase())

	return (
		<div className="flex min-w-0 items-center gap-basalt-space-md">
			<CallerProjectMark project={project} size={size} />
			<div className="min-w-0 flex-1">
				<div className="flex min-w-0 items-center gap-basalt-space-xs">
					<span
						className="truncate text-basalt-sm font-medium text-basalt-foreground"
						title={project ? `${project.title} · ${project.description}` : owner}
					>
						{project ? project.title : owner}
					</span>
					{showSlug ? (
						<span className="shrink-0 font-mono text-basalt-xs text-basalt-muted-foreground">
							{owner}
						</span>
					) : null}
					{project?.archived ? <Badge tone="neutral">Archived</Badge> : null}
					{showLinks && project ? <CallerProjectLinks project={project} /> : null}
				</div>
				{description ? (
					<p className="truncate text-basalt-xs text-basalt-muted-foreground" title={description}>
						{description}
					</p>
				) : null}
			</div>
		</div>
	)
}
