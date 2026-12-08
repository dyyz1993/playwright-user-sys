import { describe, expect, it } from 'vitest';
import { buttonVariants } from '../button';

describe('buttonVariants contrast', () => {
  it('default variant uses AA-compliant primary background in light and dark themes', () => {
    const classes = buttonVariants({ variant: 'default' });
    expect(classes).toContain('bg-primary');
    expect(classes).toContain('text-[var(--white)]');
    expect(classes).toContain('hover:bg-[color-mix(in_srgb,var(--primary)_90%,var(--black))]');
    expect(classes).toContain('dark:bg-[color-mix(in_srgb,var(--primary)_74%,var(--black))]');
    expect(classes).toContain('dark:hover:bg-[color-mix(in_srgb,var(--primary)_82%,var(--black))]');
    expect(classes).not.toContain('var(--primary)_82%,var(--white)');
  });
});
