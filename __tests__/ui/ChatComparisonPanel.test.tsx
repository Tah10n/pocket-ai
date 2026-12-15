import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { Modal, ScrollView } from 'react-native';
import { ChatComparisonPanel } from '../../src/components/ui/ChatComparisonPanel';
import type { ChatComparison } from '../../src/hooks/useChatComparison';
import '../../src/i18n';

jest.mock('react-native-css-interop', () => ({ createInteropElement: jest.requireActual<typeof import('react')>('react').createElement }));
jest.mock('../../src/services/LLMEngineService', () => ({ llmEngineService: {} }));

jest.mock('../../src/components/ui/ScreenShell', () => {
  const { View, Pressable } = jest.requireActual('react-native');
  return { ScreenSheet: View, ScreenCard: View, ScreenModalOverlay: View, ScreenIconButton: Pressable };
});
jest.mock('../../src/components/ui/MaterialSymbols', () => ({ MaterialSymbols: () => null }));
jest.mock('../../src/components/ui/ThinkingPulse', () => ({ ThinkingPulse: () => null }));

function comparison(running: boolean): ChatComparison {
  return { running, variants: [
    { state: 'running', content: 'First', thoughtContent: '', generation: { temperature: 0.3, seed: 1, maxTokens: 256, topP: 0.9 } },
    { state: 'completed', content: 'Second', thoughtContent: '', generation: { temperature: 0.8, seed: 2, maxTokens: 256, topP: 0.9 } },
  ] };
}

it('reads short questions as plain text without a disabled disclosure', () => {
  const view = render(<ChatComparisonPanel comparison={comparison(false)} question="Why?"
    onStop={jest.fn()} onChoose={jest.fn()} onClose={jest.fn()} />);
  const question = view.getByTestId('chat-comparison-question');
  expect(question.props.onPress).toBeUndefined();
  expect(question.props.accessibilityState?.disabled).toBeFalsy();
});

it('keeps both answers in one sheet, with a collapsible question and optional settings', () => {
  const close = jest.fn();
  const choose = jest.fn();
  const view = render(<ChatComparisonPanel comparison={comparison(false)} question={'Question '.repeat(20)}
    onStop={jest.fn()} onChoose={choose} onClose={close} />);
  expect(view.UNSAFE_getAllByType(ScrollView)).toHaveLength(1);
  const question = view.getByTestId('chat-comparison-question');
  expect(question.props.accessibilityState.expanded).toBe(false);
  fireEvent.press(question);
  expect(question.props.accessibilityState.expanded).toBe(true);
  expect(view.queryByTestId('chat-comparison-settings')).toBeNull();
  fireEvent.press(view.getByTestId('chat-comparison-details'));
  expect(view.getByText('comparison.limits')).toBeTruthy();
  expect(view.getAllByText(/comparison.parameters/u)).toHaveLength(2);
  fireEvent(view.UNSAFE_getByType(Modal), 'requestClose', {});
  expect(close).toHaveBeenCalledTimes(1);
  expect(choose).not.toHaveBeenCalled();
});

it('shows separate statuses, stops only the chosen slot, and waits for drain before selection', () => {
  const stop = jest.fn();
  const choose = jest.fn();
  const close = jest.fn();
  const view = render(<ChatComparisonPanel comparison={comparison(true)} onStop={stop} onChoose={choose} onClose={close} />);
  expect(view.getByText('comparison.description')).toBeTruthy();
  expect(view.queryByText('comparison.drainHint')).toBeNull();
  fireEvent.press(view.getByTestId('chat-comparison-stop-0'));
  expect(stop).toHaveBeenCalledWith(0);
  fireEvent.press(view.getByTestId('chat-comparison-choose-1'));
  expect(choose).not.toHaveBeenCalled();
  view.rerender(<ChatComparisonPanel comparison={comparison(false)} onStop={stop} onChoose={choose} onClose={close} />);
  expect(view.getByText('comparison.description')).toBeTruthy();
  fireEvent.press(view.getByTestId('chat-comparison-choose-1'));
  expect(choose).toHaveBeenCalledWith(1);
  fireEvent.press(view.getByTestId('chat-comparison-close'));
  expect(close).toHaveBeenCalledTimes(1);
});

it('shows the comparison memory error once without empty cards or unrelated validation errors', () => {
  const state = comparison(false);
  state.errorCode = 'model_memory_insufficient';
  state.variants.forEach(variant => {
    variant.state = 'error';
    variant.content = '';
    variant.generation.output = { mode: 'gbnf', grammar: 'root ::= "OK"' };
  });
  const props = { onStop: jest.fn(), onChoose: jest.fn(), onClose: jest.fn() };
  const view = render(<ChatComparisonPanel comparison={state} {...props} />);
  expect(view.getByText('comparison.insufficientMemory')).toBeTruthy();
  expect(view.queryByText('comparison.description')).toBeNull();
  expect(view.queryByText('comparison.validation.unavailable')).toBeNull();
  expect(view.queryByTestId('chat-comparison-0')).toBeNull();
  expect(view.queryByTestId('chat-comparison-1')).toBeNull();
  expect(view.queryByTestId('chat-comparison-details')).toBeNull();
  state.variants[0].thoughtContent = 'Internal reasoning without a visible answer';
  state.variants[1].content = '  \n';
  view.rerender(<ChatComparisonPanel comparison={state} {...props} />);
  expect(view.queryByTestId('chat-comparison-0')).toBeNull();
  expect(view.queryByTestId('chat-comparison-1')).toBeNull();
  fireEvent.press(view.getByTestId('chat-comparison-back'));
  expect(props.onClose).toHaveBeenCalledTimes(1);
  expect(props.onChoose).not.toHaveBeenCalled();
});

it('keeps partial answers visible on a shared failure and disables replacement', () => {
  const state = comparison(false);
  state.errorCode = 'engine_recovery_required';
  state.variants[0].state = 'error';
  state.variants[1].state = 'error';
  state.variants[1].content = '';
  const props = { onStop: jest.fn(), onChoose: jest.fn(), onClose: jest.fn() };
  const view = render(<ChatComparisonPanel comparison={state} {...props} />);
  expect(view.getByTestId('chat-comparison-content-0').props.children).toBe('First');
  fireEvent.press(view.getByTestId('chat-comparison-choose-0'));
  expect(props.onChoose).not.toHaveBeenCalled();
});

it('localizes a slot failure without blocking selection of the successful answer', () => {
  const state = comparison(false);
  state.variants[0].state = 'error';
  state.variants[0].errorCode = 'model_memory_insufficient';
  state.variants[0].content = '';
  const choose = jest.fn();
  const view = render(<ChatComparisonPanel comparison={state} onStop={jest.fn()} onChoose={choose} onClose={jest.fn()} />);
  expect(view.getByTestId('chat-comparison-error-0').props.children).toBe('common.errors.modelMemoryInsufficient');
  expect(view.queryByText('comparison.waiting')).toBeNull();
  fireEvent.press(view.getByTestId('chat-comparison-choose-0'));
  expect(choose).not.toHaveBeenCalled();
  fireEvent.press(view.getByTestId('chat-comparison-choose-1'));
  expect(choose).toHaveBeenCalledWith(1);
});

it('removes the waiting hint on cancellation even while the other slot drains', () => {
  const state = comparison(true);
  state.variants[0].content = '';
  const props = { onStop: jest.fn(), onChoose: jest.fn(), onClose: jest.fn() };
  const view = render(<ChatComparisonPanel comparison={state} {...props} />);
  expect(view.getByText('comparison.waiting')).toBeTruthy();
  expect(view.getByTestId('chat-comparison-waiting-0').props.accessibilityState.busy).toBe(true);
  expect(view.queryByTestId('chat-comparison-content-0')).toBeNull();
  expect(view.queryByTestId('chat-comparison-waiting-1')).toBeNull();
  state.variants[0].state = 'cancelling';
  view.rerender(<ChatComparisonPanel comparison={state} {...props} />);
  expect(view.queryByTestId('chat-comparison-waiting-0')).toBeNull();
  state.variants[0].state = 'cancelled';
  view.rerender(<ChatComparisonPanel comparison={state} {...props} />);
  expect(view.queryByText('comparison.waiting')).toBeNull();
  expect(view.getByText('comparison.states.cancelled')).toBeTruthy();
});

it('replaces the activity indicator independently for each first visible answer', () => {
  const state = comparison(true);
  state.variants[0].content = '  \n';
  state.variants[1].state = 'running';
  state.variants[1].content = '';
  const props = { onStop: jest.fn(), onChoose: jest.fn(), onClose: jest.fn() };
  const view = render(<ChatComparisonPanel comparison={state} {...props} />);
  expect(view.getAllByText('comparison.waiting')).toHaveLength(2);
  state.variants[1].content = 'Answer';
  view.rerender(<ChatComparisonPanel comparison={state} {...props} />);
  expect(view.getByTestId('chat-comparison-waiting-0')).toBeTruthy();
  expect(view.queryByTestId('chat-comparison-waiting-1')).toBeNull();
  expect(view.getByTestId('chat-comparison-content-1').props.children).toBe('Answer');
});

it('waits for final format details after both slots finish and before the model is restored', () => {
  const state = comparison(true);
  state.variants.forEach(variant => {
    variant.state = 'completed';
    variant.generation.output = { mode: 'gbnf', grammar: 'root ::= "First" | "Second"' };
  });
  const props = { onStop: jest.fn(), onChoose: jest.fn(), onClose: jest.fn() };
  const view = render(<ChatComparisonPanel comparison={state} {...props} />);
  expect(view.getAllByText('comparison.validation.pending')).toHaveLength(2);
  expect(view.queryByText('comparison.validation.unavailable')).toBeNull();
  expect(view.queryByText('comparison.waiting')).toBeNull();
  fireEvent.press(view.getByTestId('chat-comparison-choose-1'));
  expect(props.onChoose).not.toHaveBeenCalled();

  state.running = false;
  state.variants.forEach(variant => {
    variant.structuredOutput = { mode: 'gbnf', status: 'not_applicable' };
  });
  view.rerender(<ChatComparisonPanel comparison={state} {...props} />);
  expect(view.queryByText('comparison.validation.pending')).toBeNull();
  expect(view.getAllByText('comparison.validation.not_applicable')).toHaveLength(2);
  fireEvent.press(view.getByTestId('chat-comparison-choose-1'));
  expect(props.onChoose).toHaveBeenCalledWith(1);
});

it('identifies the requested format without a second waiting message during generation', () => {
  const state = comparison(true);
  state.variants[0].generation.output = { mode: 'gbnf', grammar: 'root ::= "First"' };
  state.variants[0].content = '';
  const view = render(<ChatComparisonPanel comparison={state}
    onStop={jest.fn()} onChoose={jest.fn()} onClose={jest.fn()} />);
  expect(view.getByText('comparison.waiting')).toBeTruthy();
  expect(view.getByText(/structuredOutput.activeFormat/)).toBeTruthy();
  expect(view.queryByText('comparison.validation.pending')).toBeNull();
});

it('keeps missing format results unavailable after cancellation, failure or a failed restore', () => {
  const state = comparison(true);
  state.variants.forEach(variant => {
    variant.generation.output = { mode: 'json_object' };
  });
  state.variants[0].state = 'cancelled';
  state.variants[1].state = 'error';
  const props = { onStop: jest.fn(), onChoose: jest.fn(), onClose: jest.fn() };
  const view = render(<ChatComparisonPanel comparison={state} {...props} />);
  expect(view.getAllByText('comparison.validation.unavailable')).toHaveLength(2);

  state.running = false;
  state.variants[1].state = 'completed';
  state.errorCode = 'action_failed';
  view.rerender(<ChatComparisonPanel comparison={state} {...props} />);
  expect(view.getAllByText('comparison.validation.unavailable')).toHaveLength(2);
  fireEvent.press(view.getByTestId('chat-comparison-choose-1'));
  expect(props.onChoose).not.toHaveBeenCalled();
});

it('shows validation failures and prevents selecting constrained incomplete output', () => {
  const state = comparison(false);
  state.variants[1].generation.output = { mode: 'gbnf', grammar: 'root ::= "OK"' };
  state.variants[1].structuredOutput = { mode: 'gbnf', status: 'incomplete', error: 'interrupted' };
  const choose = jest.fn();
  const view = render(<ChatComparisonPanel comparison={state} onStop={jest.fn()} onChoose={choose} onClose={jest.fn()} />);
  expect(view.getByText('comparison.validation.incomplete')).toBeTruthy();
  fireEvent.press(view.getByTestId('chat-comparison-choose-1'));
  expect(choose).not.toHaveBeenCalled();
});
