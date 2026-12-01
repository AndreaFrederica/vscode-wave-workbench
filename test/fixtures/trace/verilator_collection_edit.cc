// SPDX-License-Identifier: MPL-2.0
#include "Vlive_collections_memory.h"
#include "Vlive_collections_memory___024root.h"
#include "verilator_checkpoint.h"
#include "verilator_deposit.h"
#include <array>
#include <bitset>
#include <iomanip>
#include <iostream>
#include <vector>

int main(int argc, char** argv) {
  VerilatedContext context;
  context.commandArgs(argc, argv);
  Vlive_collections_memory model{&context};
  std::uint32_t tick = 0;
  const bool restored = wave_workbench::restore_checkpoint(context, model, tick);
  if (!restored) model.eval();
  auto& state = model.rootp->__Vnontrivs;
  const std::array collections{
    &state.live_collections_memory__DOT__dynamic_values,
    &state.live_collections_memory__DOT__queue_values,
  };
  auto& keyed = state.live_collections_memory__DOT__keyed_values;
  auto& named = state.live_collections_memory__DOT__named_values;
  const auto& activeKey = state.live_collections_memory__DOT__name_key;
  constexpr std::string_view integerName = "TOP.keyed_values[-3]";
  constexpr std::string_view stringName = R"(TOP.named_values["a\u002eb\u0020x\u005d"])";
  constexpr std::string_view altName = R"(TOP.named_values["alt"])";
  constexpr auto integerPresent = "TOP.key_present";
  constexpr auto stringPresent = "TOP.name_present";
  constexpr auto altPresent = "TOP.alt_present";
  constexpr auto integerKey = static_cast<IData>(-3);
  const std::string stringKey = "a.b x]";
  const std::string altKey = "alt";
  constexpr std::array names{"TOP.dynamic_values", "TOP.queue_values"};
  constexpr std::array lengths{"TOP.dynamic_size", "TOP.queue_size"};
  constexpr std::uint32_t lastTick = 9;
  const auto for_elements = [&](auto visit) {
    for (int array = 0; array < 2; ++array)
      for (int index = 0; index < 3; ++index)
        visit(array, index, std::string(names[array]) + "[" + std::to_string(index) + "]");
  };
  const auto map = [&](auto emit) {
    bool first = true;
    for_elements([&](int array, int index, const std::string& name) {
      if (!first) std::cout << ',';
      first = false;
      std::cout << '"' << name << "\":";
      emit(array, index);
    });
  };
  const auto advance = [&] {
    context.time(++tick);
    model.clk = tick & 1;
    model.step = tick;
    model.eval();
  };
  const auto deposit = [&](auto& values, auto& integers, auto& strings, std::string_view target, std::string_view bits,
                           std::vector<std::string>* readbacks = nullptr) {
    const auto write = [&](std::string_view name, auto& value) {
      const auto selection = wave_workbench::packed_signal_selection(target, name, 7, 0);
      if (!selection || bits.size() != selection->width) return false;
      const auto edit = std::bitset<8>(std::string(bits)).to_ulong() << selection->shift;
      value = (value & ~selection->mask()) | edit;
      if (readbacks) {
        const auto updated = std::bitset<8>(value >> selection->shift).to_string();
        readbacks->push_back(updated.substr(8 - selection->width));
      }
      return true;
    };
    if (integers.exists(integerKey) && write(integerName, integers.atWrite(integerKey))) return true;
    if (strings.exists(stringKey) && write(stringName, strings.atWrite(stringKey))) return true;
    if (strings.exists(altKey) && write(altName, strings.atWrite(altKey))) return true;
    bool changed = false;
    for_elements([&](int array, int index, const std::string& name) {
      if (!changed && index < values[array]->size()) changed = write(name, values[array]->atWrite(index));
    });
    return changed;
  };
  for (std::string command; std::getline(std::cin, command);) {
    if (wave_workbench::checkpoint_command(command, tick, context, model, tick)) continue;
    const auto scheduled = command.starts_with("advance-edits ");
    std::vector<std::string> readbacks;
    if (command == "advance" && tick < lastTick) {
      advance();
    } else if (scheduled) {
      auto pending = std::string_view(command).substr(14);
      const auto endTick = pending.find('\t');
      auto valid = tick < lastTick && endTick != std::string_view::npos &&
                   pending.substr(0, endTick) == std::to_string(tick + 1) && endTick + 1 < pending.size();
      if (valid) pending.remove_prefix(endTick + 1);
      std::array staged{*collections[0], *collections[1]};
      auto stagedKeyed = keyed;
      auto stagedNamed = named;
      std::array edits{&staged[0], &staged[1]};
      while (valid && !pending.empty()) {
        const auto end = pending.find('\t');
        const auto edit = pending.substr(0, end);
        pending.remove_prefix(end == std::string_view::npos ? pending.size() : end + 1);
        valid = edit.starts_with("deposit ") &&
          wave_workbench::detail::write_signal_value(edit.substr(8), [&](auto target, auto bits) {
            return deposit(edits, stagedKeyed, stagedNamed, target, bits, &readbacks);
          });
      }
      if (!valid) {
        std::cout << "{\"scheduledEditError\":\"Invalid collection edit or simulation tick.\"}" << std::endl;
        continue;
      }
      *collections[0] = std::move(staged[0]);
      *collections[1] = std::move(staged[1]);
      keyed = std::move(stagedKeyed);
      named = std::move(stagedNamed);
      advance();
    } else if (command.starts_with("deposit ")) {
      if (!wave_workbench::deposit_command(command, [&](auto target, auto bits) {
        return deposit(collections, keyed, named, target, bits);
      })) continue;
      model.eval();
    } else if (command != "current") {
      return 1;
    }
    std::cout << '{';
    if (scheduled) {
      std::cout << "\"scheduledEditDeposits\":[";
      for (std::size_t index = 0; index < readbacks.size(); ++index) {
        if (index) std::cout << ',';
        std::cout << '"' << readbacks[index] << '"';
      }
      std::cout << "],";
    }
    std::cout << "\"snapshot\":{\"tick\":\"" << tick
              << "\",\"scale\":\"1ns\",\"persistentCheckpoints\":true,\"restoredCheckpoint\":"
              << (restored ? "true" : "false") << ",\"done\":" << (tick == lastTick ? "true" : "false");
    if (tick < lastTick) std::cout << ",\"nextEditableTick\":\"" << tick + 1 << '"';
    std::cout << ",\"depositCollections\":{\"TOP.dynamic_values\":\"TOP.dynamic_size\",\"TOP.queue_values\":\"TOP.queue_size\"}"
              << ",\"associativeDefaults\":{\"TOP.keyed_values\":\"00000000\",\"TOP.named_values\":\"00000000\"}"
              << ",\"stringKeySamples\":{\"TOP.name_key\":\"TOP.name_key_bytes\"}"
              << ",\"depositAssociative\":{" << std::quoted(integerName.data()) << ':' << std::quoted(integerPresent)
              << ',' << std::quoted(stringName.data()) << ':' << std::quoted(stringPresent)
              << ',' << std::quoted(altName.data()) << ':' << std::quoted(altPresent) << '}'
              << ",\"depositSignals\":[";
    for_elements([&](int array, int index, const std::string& name) {
      if (array || index) std::cout << ',';
      std::cout << '"' << name << '"';
    });
    for (const auto name : {integerName, stringName, altName})
      std::cout << ',' << std::quoted(name.data());
    std::cout << "],\"depositRanges\":{";
    map([](int, int) { std::cout << "[7,0]"; });
    for (const auto name : {integerName, stringName, altName})
      std::cout << ',' << std::quoted(name.data()) << ":[7,0]";
    std::cout << "},\"sampleShapes\":{";
    map([](int, int) {
      std::cout << "{\"signed\":false,\"range\":[7,0],\"unpacked\":{\"range\":[0,2],\"twoState\":false}}";
    });
    for (const auto name : {integerName, stringName, altName})
      std::cout << ',' << std::quoted(name.data()) << ":{\"signed\":false,\"range\":[7,0]}";
    std::cout << ",\"TOP.key_index\":{\"signed\":true,\"range\":[31,0]}";
    std::cout << "},\"values\":{";
    map([&](int array, int index) {
      const auto& values = *collections[array];
      std::cout << '"';
      if (index < values.size()) std::cout << std::bitset<8>(values.at(index));
      else std::cout << "xxxxxxxx";
      std::cout << '"';
    });
    for (int array = 0; array < 2; ++array)
      std::cout << ",\"" << lengths[array] << "\":\"" << std::bitset<32>(collections[array]->size()) << '"';
    std::cout << ",\"TOP.key_index\":\"" << std::bitset<32>(tick == 0 || tick >= 7 ? -2 : -3) << '"';
    constexpr std::size_t keyCapacity = 16;
    if (activeKey.size() > keyCapacity) return 2;
    std::cout << ",\"TOP.name_key_bytes\":\"" << std::bitset<16>(activeKey.size());
    for (const unsigned char byte : activeKey) std::cout << std::bitset<8>(byte);
    std::cout << std::string((keyCapacity - activeKey.size()) * 8, '0') << '"';
    const auto emit_associative = [](std::string_view name, const char* present, bool exists, CData value) {
      std::cout << ',' << std::quoted(name.data()) << ":"
                << std::quoted(exists ? std::bitset<8>(value).to_string() : "xxxxxxxx")
                << ',' << std::quoted(present) << ":\"" << unsigned(exists) << '"';
    };
    emit_associative(integerName, integerPresent, keyed.exists(integerKey), std::as_const(keyed).at(integerKey));
    emit_associative(stringName, stringPresent, named.exists(stringKey), std::as_const(named).at(stringKey));
    emit_associative(altName, altPresent, named.exists(altKey), std::as_const(named).at(altKey));
    std::cout << ",\"TOP.result\":\"" << std::bitset<8>(model.result) << "\"}}}" << std::endl;
  }
  model.final();
}
