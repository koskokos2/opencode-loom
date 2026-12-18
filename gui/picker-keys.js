// A frame can't intercept chords while a text field owns focus. Desktop
// 2.6.0 accepts Tab and Shift+Tab; newer fields also accept mod/alt chords.
const pickerKeys = ["Tab", "Shift+Tab", "mod+1", "mod+2", "mod+3", "mod+4", "mod+5", "mod+w"]
module.exports = { pickerKeys }
