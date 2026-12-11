import { describe, it, expect, vi } from 'vitest';
import { forwardRef } from 'react';
import { createPortal } from 'react-dom';
import { render, screen, fireEvent } from '@testing-library/react';
import { EmptyState } from '@/components/ui/empty-state';

describe('EmptyState', () => {
  it('renders title and description', () => {
    render(<EmptyState title="Sin datos" description="No hay registros" />);
    expect(screen.getByText('Sin datos')).toBeInTheDocument();
    expect(screen.getByText('No hay registros')).toBeInTheDocument();
  });

  it('renders an icon element', () => {
    const Icon = ({ className }: { className?: string }) => <svg data-testid="icon" className={className} />;
    render(<EmptyState icon={Icon} title="Vacío" />);
    expect(screen.getByTestId('icon')).toBeInTheDocument();
  });

  // Regression: lucide-react icons are `forwardRef` objects, not functions.
  // Rendering the component reference itself trips React error #31.
  it('renders a forwardRef icon component', () => {
    const RefIcon = forwardRef<SVGSVGElement, { className?: string }>(function RefIcon(
      { className },
      ref
    ) {
      return <svg data-testid="ref-icon" ref={ref} className={className} />;
    });
    RefIcon.displayName = 'RefIcon';

    render(<EmptyState icon={RefIcon} title="Vacío" />);
    expect(screen.getByTestId('ref-icon')).toBeInTheDocument();
  });

  // Portals are valid ReactNode children but not component references: they
  // must keep rendering as nodes instead of being instantiated as <Icon/>.
  it('renders a portal node as-is', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const portal = createPortal(<span data-testid="portal-icon" />, host);

    render(<EmptyState icon={portal} title="Vacío" />);
    expect(screen.getByTestId('portal-icon')).toBeInTheDocument();
    host.remove();
  });

  it('renders an action button and fires onAction', () => {
    const onAction = vi.fn();
    render(<EmptyState title="Vacío" actionLabel="Reintentar" onAction={onAction} />);
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(onAction).toHaveBeenCalled();
  });

  it('renders a custom action node', () => {
    render(<EmptyState title="Vacío" action={<button>Custom</button>} />);
    expect(screen.getByText('Custom')).toBeInTheDocument();
  });
});