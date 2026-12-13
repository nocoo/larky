import { LayerCard } from '@nocoo/basalt/components/layer-card'
import { Skeleton } from '@nocoo/basalt/components/skeleton'

export function PageSkeleton() {
	return (
		<div className="flex flex-col gap-basalt-layout-lg" aria-busy="true" aria-label="Loading view">
			<div className="flex flex-col gap-basalt-space-sm">
				<Skeleton width="12rem" height="1.75rem" />
				<Skeleton width="24rem" height="0.875rem" />
			</div>
			<LayerCard>
				<LayerCard.Header divided>
					<Skeleton width="9rem" height="1rem" />
				</LayerCard.Header>
				<LayerCard.Body className="flex flex-col gap-basalt-space-lg">
					<Skeleton width="84%" height="0.875rem" />
					<Skeleton width="60%" height="0.875rem" />
					<Skeleton width="72%" height="0.875rem" />
				</LayerCard.Body>
			</LayerCard>
		</div>
	)
}
