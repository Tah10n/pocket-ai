import { useEffect, useState } from 'react';

// Docked keyboards may briefly report visible with zero insets while animating.
const FLOATING_IME_SETTLE_MS = 350;

export function useFloatingKeyboardComposer(enabled: boolean, owner: string) {
    const [inputFocused, setInputFocused] = useState(false);
    const [visibleWithoutBottomInset, setVisibleWithoutBottomInset] = useState(false);
    const [position, setPosition] = useState<{ owner: string; raised: boolean } | null>(null);
    const eligible = enabled && inputFocused && visibleWithoutBottomInset;

    useEffect(() => {
        setPosition(null);
        if (!eligible) return;
        const timer = setTimeout(() => setPosition({ owner, raised: false }), FLOATING_IME_SETTLE_MS);
        return () => clearTimeout(timer);
    }, [eligible, owner]);

    const canMove = eligible && position?.owner === owner;
    const togglePosition = () => {
        setPosition(current => current?.owner === owner ? { owner, raised: !current.raised } : current);
    };
    return {
        setInputFocused,
        setVisibleWithoutBottomInset,
        isComposerRaised: canMove && position.raised,
        moveComposer: canMove ? togglePosition : undefined,
    };
}
