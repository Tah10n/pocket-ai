import React from 'react';
import { StyleSheet } from 'react-native';
import { Box } from '../ui/box';
import { Input, InputField, type InputFieldProps } from '../ui/input';

// Android scrolls only the focused TextInput into view. Draw the outline behind
// that same rectangle so its bottom edge cannot be left outside the viewport.
export function ModelFileInput({ testID, ...props }: Omit<InputFieldProps, 'style' | 'testID'> & { testID: string }) {
  return (
    <Box testID={`${testID}-frame`} collapsable={false}>
      <Input pointerEvents="none" accessible={false} style={StyleSheet.absoluteFill} />
      <InputField {...props} testID={testID} style={styles.field} />
    </Box>
  );
}

const styles = StyleSheet.create({
  field: { minHeight: 44, paddingHorizontal: 12 },
});
