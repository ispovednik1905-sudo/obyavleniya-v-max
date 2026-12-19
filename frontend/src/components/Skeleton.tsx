export function ListingSkeleton() {
  return (
    <div className="listing-card skeleton" aria-hidden="true">
      <div className="skeleton-photo" />
      <div className="skeleton-lines">
        <div className="skeleton-line" />
        <div className="skeleton-line short" />
        <div className="skeleton-line" />
      </div>
    </div>
  );
}

export function ListingSkeletonList({ count = 4 }: { count?: number }) {
  return (
    <div className="listing-list">
      {Array.from({ length: count }, (_, index) => (
        <ListingSkeleton key={index} />
      ))}
    </div>
  );
}