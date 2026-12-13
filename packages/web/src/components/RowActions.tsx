import { Button } from '@nocoo/basalt/components/button'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@nocoo/basalt/components/dropdown-menu'
import { MoreHorizontal } from '@nocoo/basalt/icons'
import { Fragment, type ReactNode } from 'react'

export interface RowActionItem {
	id: string
	label: string
	icon?: ReactNode
	destructive?: boolean
	disabled?: boolean
	onSelect: () => void
}

export function RowActions({
	actions,
	label = 'Row actions',
}: {
	actions: readonly RowActionItem[]
	label?: string
}) {
	if (actions.length === 0) return null

	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button variant="ghost" size="icon-sm" aria-label={label}>
					<MoreHorizontal />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end">
				{actions.map((action, index) => {
					const showSeparator =
						Boolean(action.destructive) && index > 0 && !actions[index - 1]?.destructive
					return (
						<Fragment key={action.id}>
							{showSeparator && <DropdownMenuSeparator />}
							<DropdownMenuItem
								variant={action.destructive ? 'destructive' : 'default'}
								disabled={action.disabled}
								onSelect={action.onSelect}
							>
								{action.icon}
								<span>{action.label}</span>
							</DropdownMenuItem>
						</Fragment>
					)
				})}
			</DropdownMenuContent>
		</DropdownMenu>
	)
}
