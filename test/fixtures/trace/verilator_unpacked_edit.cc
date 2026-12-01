// SPDX-License-Identifier: MPL-2.0
#include "Vlive_unpacked_memory.h"
#include "Vlive_unpacked_memory___024root.h"
#ifndef WW_UNPACKED_FORCE
#include "verilator_checkpoint.h"
#endif
#include "verilator_force.h"
#include <array>
#include <bitset>
#include <iostream>
#include <vector>

struct Word {
  unsigned value;
  unsigned forced;
  unsigned force_value;
};

int main(int argc, char** argv) {
  constexpr std::array<std::string_view, 4> paths{
      "TOP.words[-1][2]", "TOP.words[-1][3]", "TOP.words[0][2]", "TOP.words[0][3]"};
  VerilatedContext context;
  context.commandArgs(argc, argv);
  Vlive_unpacked_memory model{&context};
  std::uint32_t tick = 0;
  auto& words = model.rootp->live_unpacked_memory__DOT__words;
#ifdef WW_UNPACKED_FORCE
  auto& enables = model.rootp->live_unpacked_memory__DOT__words__VforceEn;
  auto& values = model.rootp->live_unpacked_memory__DOT__words__VforceVal;
  constexpr bool checkpoints = false;
  constexpr bool restored = false;
#else
  constexpr bool checkpoints = true;
  const bool restored = wave_workbench::restore_checkpoint(context, model, tick);
#endif
  if (!restored) model.eval();
  const auto read = [&] {
    std::array<Word, paths.size()> state{};
    for (unsigned i = 0; i < paths.size(); ++i) {
      state[i].value = words[i / 2][i % 2];
#ifdef WW_UNPACKED_FORCE
      state[i].forced = enables[i / 2][i % 2];
      state[i].force_value = values[i / 2][i % 2];
#endif
    }
    return state;
  };
  const auto commit = [&](const auto& state) {
    for (unsigned i = 0; i < paths.size(); ++i) {
      const auto& data = state[i];
      words[i / 2][i % 2] = data.value;
#ifdef WW_UNPACKED_FORCE
      enables[i / 2][i % 2] = data.forced;
      values[i / 2][i % 2] = data.force_value;
#endif
    }
    model.eval();
  };
  const auto write = [&](auto& state, std::string_view target, std::string_view bits, bool force,
                         std::vector<std::string>* deposits = nullptr) {
    for (unsigned i = 0; i < paths.size(); ++i) {
      const auto selected = wave_workbench::packed_signal_selection(target, paths[i], 7, 0);
      if (!selected) continue;
      const auto mask = selected->mask();
      if (bits.empty()) {
        // A released procedure variable keeps the last effective value until the next RTL write.
        const auto released = state[i].forced & mask;
        state[i].value = (state[i].value & ~released) | (state[i].force_value & released);
        state[i].forced &= ~mask;
        return true;
      }
      if (bits.size() != selected->width || (!force && (state[i].forced & mask))) return false;
      const auto value = std::bitset<8>(std::string(bits)).to_ulong() << selected->shift;
      auto& destination = force ? state[i].force_value : state[i].value;
      destination = (destination & ~mask) | value;
      if (force) state[i].forced |= mask;
      if (deposits && !force) {
        const auto readback = std::bitset<8>(destination >> selected->shift).to_string();
        deposits->push_back(readback.substr(8 - selected->width));
      }
      return true;
    }
    return false;
  };
  const auto quote = [](auto value) { std::cout << '"' << value << '"'; };
  constexpr std::uint32_t last = 9;
  const auto advance = [&] {
    context.time(++tick);
    if (tick == 1) model.data = 0x12;
    if (tick == 3) model.data = 0x34;
    if (tick == 6) model.data = 0x56;
    model.clk = tick == 1 || tick == 4 || tick == 7;
    model.eval();
  };
  for (std::string command; std::getline(std::cin, command);) {
#ifndef WW_UNPACKED_FORCE
    if (wave_workbench::checkpoint_command(command, tick, context, model, tick)) continue;
#endif
    auto state = read();
    std::vector<std::string> deposits;
    if (command == "advance") {
      if (tick < last) advance();
    } else if (command.starts_with("advance-edits ")) {
      auto pending = std::string_view(command).substr(14);
      const auto end_tick = pending.find('\t');
      auto valid = tick < last && end_tick != std::string_view::npos &&
                   pending.substr(0, end_tick) == std::to_string(tick + 1) && end_tick + 1 < pending.size();
      if (valid) pending.remove_prefix(end_tick + 1);
      while (valid && !pending.empty()) {
        const auto end = pending.find('\t');
        const auto edit = pending.substr(0, end);
        pending.remove_prefix(end == std::string_view::npos ? pending.size() : end + 1);
        if (edit.starts_with("deposit ")) {
          valid = wave_workbench::detail::write_signal_value(edit.substr(8), [&](auto target, auto bits) {
            return write(state, target, bits, false, &deposits);
          });
#ifdef WW_UNPACKED_FORCE
        } else if (edit.starts_with("force ")) {
          valid = wave_workbench::detail::write_signal_value(edit.substr(6), [&](auto target, auto bits) {
            return write(state, target, bits, true);
          });
        } else if (edit.starts_with("release ")) {
          valid = write(state, edit.substr(8), "", false);
#endif
        } else valid = false;
      }
      if (!valid) {
        std::cout << "{\"scheduledEditError\":\"Invalid edit or simulation tick.\"}" << std::endl;
        continue;
      }
      commit(state);
      advance();
    } else if (command.starts_with("deposit ")) {
      if (!wave_workbench::deposit_command(command, [&](auto target, auto bits) {
        return write(state, target, bits, false);
      })) continue;
      commit(state);
#ifdef WW_UNPACKED_FORCE
    } else if (command.starts_with("force ") || command.starts_with("release ")) {
      if (!wave_workbench::force_command(command,
            [&](auto target, auto bits) { return write(state, target, bits, true); },
            [&](auto target) { return write(state, target, "", false); })) continue;
      commit(state);
#endif
    } else if (command != "current") {
      return 1;
    }

    state = read();
    const auto emit_list = [&](auto include) {
      bool comma = false;
      for (unsigned i = 0; i < paths.size(); ++i) {
        if (!include(i)) continue;
        if (comma) std::cout << ',';
        quote(paths[i]);
        comma = true;
      }
    };
    const auto emit_map = [&](auto value) {
      for (unsigned i = 0; i < paths.size(); ++i) {
        if (i) std::cout << ',';
        quote(paths[i]);
        std::cout << ':';
        value(i);
      }
    };
    std::cout << '{';
    if (command.starts_with("advance-edits ")) {
      std::cout << "\"scheduledEditDeposits\":[";
      for (std::size_t index = 0; index < deposits.size(); ++index) {
        if (index) std::cout << ',';
        quote(deposits[index]);
      }
      std::cout << "],";
    }
    std::cout << "\"snapshot\":{\"tick\":\"" << tick << "\",\"scale\":\"1ns\",\"done\":"
              << (tick == last ? "true" : "false") << ",\"persistentCheckpoints\":"
              << (checkpoints ? "true" : "false") << ",\"restoredCheckpoint\":" << (restored ? "true" : "false");
    if (tick < last) std::cout << ",\"nextEditableTick\":\"" << tick + 1 << '"';
    std::cout << ",\"depositSignals\":[";
    emit_list([](unsigned) { return true; });
    std::cout << "],\"depositRanges\":{";
    emit_map([](unsigned) { std::cout << "[7,0]"; });
#ifdef WW_UNPACKED_FORCE
    std::cout << "},\"forceSignals\":[";
    emit_list([](unsigned) { return true; });
    std::cout << "],\"forcedSignals\":[";
    emit_list([&](unsigned i) { return state[i].forced != 0; });
    std::cout << "],\"forceRanges\":{";
    emit_map([](unsigned) { std::cout << "[7,0]"; });
    std::cout << "},\"forceMasks\":{";
    emit_map([&](unsigned i) { quote(std::bitset<8>(state[i].forced)); });
#endif
    std::cout << "},\"sampleShapes\":{";
    emit_map([](unsigned) {
      std::cout << "{\"signed\":false,\"range\":[7,0],\"unpacked\":{\"dimensions\":[[-1,0],[3,2]],\"twoState\":false}}";
    });
    std::cout << ",\"TOP.row\":{\"signed\":true,\"range\":[1,0]}},\"values\":{";
    emit_map([&](unsigned i) {
      const auto& word = state[i];
      quote(std::bitset<8>((word.value & ~word.forced) | (word.force_value & word.forced)));
    });
    std::cout << ",\"TOP.row\":";
    quote(tick < 4 ? "11" : "00");
    std::cout << ",\"TOP.a\":";
    quote(std::bitset<8>(model.a));
    std::cout << ",\"TOP.b\":";
    quote(std::bitset<8>(model.b));
    std::cout << ",\"TOP.c\":";
    quote(std::bitset<8>(model.c));
    std::cout << "}}}" << std::endl;
  }
  model.final();
}
