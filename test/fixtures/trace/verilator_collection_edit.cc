// SPDX-License-Identifier: MPL-2.0
#include "Vlive_collections_memory.h"
#include "Vlive_collections_memory___024root.h"
#include "verilator_checkpoint.h"
#include "verilator_collection_read.h"
#include "verilator_deposit.h"
#include <array>
#include <bit>
#include <bitset>
#include <charconv>
#include <iomanip>
#include <fstream>
#include <iostream>
#include <sstream>
#include <vector>

struct ObservedKeys {
  VlAssocArray<IData, CData> integers;
  VlAssocArray<std::string, CData> strings;
};

inline VerilatedSerialize& operator<<(VerilatedSerialize& save, const ObservedKeys& keys) {
  auto copy = keys;
  return save << copy.integers << copy.strings;
}

inline VerilatedDeserialize& operator>>(VerilatedDeserialize& restore, ObservedKeys& keys) {
  return restore >> keys.integers >> keys.strings;
}

std::string selector(IData key) {
  return "[" + std::to_string(std::bit_cast<std::int32_t>(key)) + "]";
}

std::string selector(const std::string& key) {
  std::ostringstream name;
  name << "[\"";
  for (const unsigned char c : key) {
    if (c == '"' || c == '\\') name << '\\' << c;
    else if (c == '\b') name << "\\b";
    else if (c == '\f') name << "\\f";
    else if (c == '\n') name << "\\n";
    else if (c == '\r') name << "\\r";
    else if (c == '\t') name << "\\t";
    else if (c <= ' ' || c == '.' || c == '[' || c == ']' || c >= 0x7f)
      name << "\\u" << std::hex << std::setfill('0') << std::setw(4) << unsigned(c);
    else name << c;
  }
  name << "\"]";
  return name.str();
}

int main(int argc, char** argv) {
  VerilatedContext context;
  context.commandArgs(argc, argv);
  Vlive_collections_memory model{&context};
  std::uint32_t tick = 0;
  ObservedKeys observed;
  const bool restored = wave_workbench::restore_checkpoint(context, model, tick, observed);
  const bool byteKeys = std::string_view(context.commandArgsPlusMatch("byte_keys")) == "+byte_keys";
  const bool online = byteKeys || std::string_view(context.commandArgsPlusMatch("online_assoc")) == "+online_assoc";
  const bool partialKeys = byteKeys && std::string_view(context.commandArgsPlusMatch("partial_keys")) == "+partial_keys";
  const bool readCollections = partialKeys ||
      std::string_view(context.commandArgsPlusMatch("collection_queries")) == "+collection_queries";
  const bool sparseSlots = std::string_view(context.commandArgsPlusMatch("sparse_slots")) == "+sparse_slots";
  const bool slotEntry = sparseSlots && std::string_view(context.commandArgsPlusMatch("slot_entry")) == "+slot_entry";
  const bool entryCheckpoints = slotEntry &&
      std::string_view(context.commandArgsPlusMatch("entry_checkpoints")) == "+entry_checkpoints";
  std::uint32_t pendingEntry = 0;
  if (!restored) model.eval();
  auto& state = model.rootp->__Vnontrivs;
  const std::array collections{
    &state.live_collections_memory__DOT__dynamic_values,
    &state.live_collections_memory__DOT__queue_values,
  };
  auto& keyed = state.live_collections_memory__DOT__keyed_values;
  auto& named = state.live_collections_memory__DOT__named_values;
  const auto& activeKey = state.live_collections_memory__DOT__name_key;
  constexpr auto integerRoot = "TOP.keyed_values";
  constexpr auto stringRoot = "TOP.named_values";
  if (!online) {
    observed.integers.atWrite(static_cast<IData>(-3)) = 1;
    observed.strings.atWrite("a.b x]") = 1;
    observed.strings.atWrite("alt") = 1;
  }
  constexpr std::array names{"TOP.dynamic_values", "TOP.queue_values"};
  constexpr std::array lengths{"TOP.dynamic_size", "TOP.queue_size"};
  const std::uint32_t slotInterval = sparseSlots ? 2 : 1;
  const std::uint32_t lastTick = (online ? 11 : 9) * slotInterval;
  const auto nextOrdinaryTick = [&] { return tick + slotInterval - tick % slotInterval; };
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
    tick = nextOrdinaryTick();
    context.time(tick);
    model.step = tick / slotInterval;
    model.clk = model.step & 1;
    model.eval();
  };
  const auto for_associative = [&](auto visit) {
    for (const auto& [key, _] : observed.integers)
      visit(integerRoot + selector(key), "TOP.key_present" + selector(key),
            keyed.exists(key), std::as_const(keyed).at(key));
    for (const auto& [key, _] : observed.strings)
      visit(stringRoot + selector(key), "TOP.name_present" + selector(key),
            named.exists(key), std::as_const(named).at(key));
  };
  const auto read = [&](std::string_view path) -> wave_workbench::CollectionReadValue {
    if (partialKeys && path.starts_with("TOP.keyed_values[")) {
      for (const auto& [key, value] : keyed)
        if (path == integerRoot + selector(key)) return {std::bitset<8>(value).to_string()};
      return {{}, true};
    }
    if (partialKeys && path.starts_with("TOP.named_values[")) {
      if (path == R"(TOP.named_values["unavailable"])") return {};
      if (restored && (pendingEntry ? pendingEntry : tick) == 3 && path == R"(TOP.named_values["\u00ff\u002e"])" &&
          std::ifstream("change-replay-collection-reply"))
        return {std::string("11110000")};
      for (const auto& [key, value] : named)
        if (path == stringRoot + selector(key)) return {std::bitset<8>(value).to_string()};
      return {{}, true};
    }
    const auto dynamic = wave_workbench::read_unpacked_element<8>(path, names[0], *collections[0]);
    return {dynamic ? dynamic : wave_workbench::read_unpacked_element<8>(path, names[1], *collections[1])};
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
    for (const auto& [key, _] : integers)
      if (write(integerRoot + selector(key), integers.atWrite(key))) return true;
    for (const auto& [key, _] : strings)
      if (write(stringRoot + selector(key), strings.atWrite(key))) return true;
    bool changed = false;
    for_elements([&](int array, int index, const std::string& name) {
      if (!changed && index < values[array]->size()) changed = write(name, values[array]->atWrite(index));
    });
    return changed;
  };
  for (std::string command; std::getline(std::cin, command);) {
    if (!pendingEntry && wave_workbench::checkpoint_command(command, tick, context, model, tick, observed)) continue;
    if (pendingEntry && entryCheckpoints &&
        wave_workbench::checkpoint_entry_command(command, tick, context, model, tick, observed)) continue;
    if (readCollections && wave_workbench::read_collection_command(command, pendingEntry ? pendingEntry : tick, {}, read)) continue;
    const auto scheduled = command.starts_with("advance-edits ");
    const bool entering = slotEntry && command.starts_with("advance-entry ");
    std::vector<std::string> readbacks;
    if (command == "advance" && tick < lastTick) {
      if (pendingEntry && pendingEntry != nextOrdinaryTick()) return 1;
      advance();
    } else if (entering || (sparseSlots && command.starts_with("advance-to "))) {
      const auto deadline = std::string_view(command).substr(command.find(' ') + 1);
      std::uint32_t target = 0;
      const auto end = deadline.data() + deadline.size();
      const auto parsed = std::from_chars(deadline.data(), end, target);
      if (parsed.ec != std::errc{} || parsed.ptr != end || target <= tick) return 1;
      if (entering) {
        if (pendingEntry || target > nextOrdinaryTick() || target > lastTick) return 1;
        pendingEntry = target;
      } else {
        if ((pendingEntry && pendingEntry != target) || target >= nextOrdinaryTick() || target >= lastTick) return 1;
        tick = target;
      }
      context.time(target);
    } else if (scheduled) {
      auto pending = std::string_view(command).substr(14);
      const auto endTick = pending.find('\t');
      auto valid = tick < lastTick && (!pendingEntry || pendingEntry == nextOrdinaryTick()) && endTick != std::string_view::npos &&
                   pending.substr(0, endTick) == std::to_string(nextOrdinaryTick()) && endTick + 1 < pending.size();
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
      if (pendingEntry) return 1;
      if (!wave_workbench::deposit_command(command, [&](auto target, auto bits) {
        return deposit(collections, keyed, named, target, bits);
      })) continue;
      model.eval();
    } else if (command != "current") {
      return 1;
    }
    if (!entering) pendingEntry = 0;
    if (online) {
      for (const auto& [key, _] : keyed)
        if (!partialKeys || key != static_cast<IData>(-3)) observed.integers.atWrite(key) = 1;
      for (const auto& [key, _] : named)
        if (!partialKeys || key != "\xff.") observed.strings.atWrite(key) = 1;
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
    if (entering) std::cout << "\"timeSlotEntry\":true,";
    std::cout << "\"snapshot\":{\"tick\":\"" << (entering ? pendingEntry : tick)
              << "\",\"scale\":\"1ns\",\"persistentCheckpoints\":true,\"restoredCheckpoint\":"
              << (restored ? "true" : "false") << ",\"done\":" << (tick == lastTick ? "true" : "false");
    if (!entering && tick < lastTick) std::cout << ",\"nextEditableTick\":\"" << nextOrdinaryTick() << '"';
    if (sparseSlots) std::cout << ",\"timeBreakpoints\":true";
    if (slotEntry) std::cout << ",\"timeSlotEntryBreakpoints\":true";
    if (entryCheckpoints) std::cout << ",\"timeSlotEntryCheckpoints\":true";
    if (readCollections) std::cout << ",\"collectionReads\":true";
    std::cout << ",\"depositCollections\":{\"TOP.dynamic_values\":\"TOP.dynamic_size\",\"TOP.queue_values\":\"TOP.queue_size\"}"
              << ",\"queueCollections\":[\"TOP.queue_values\"]"
              << ",\"associativeDefaults\":{\"TOP.keyed_values\":\"00000000\",\"TOP.named_values\":\"00000000\"}";
    std::cout << (byteKeys
      ? R"(,"stringKeySamples":{"TOP.name_key":{"signal":"TOP.name_key_bytes","encoding":"bytes"}})"
      : R"(,"stringKeySamples":{"TOP.name_key":"TOP.name_key_bytes"})");
    if (online) {
      std::cout << R"(,"associativeCatalogues":{"TOP.keyed_values":{"key":"integer","element":{"signed":false,"range":[7,0]})";
      if (partialKeys) std::cout << R"(,"partial":true)";
      std::cout << R"(},"TOP.named_values":{"key":"string","element":{"signed":false,"range":[7,0]})";
      if (byteKeys) std::cout << R"(,"stringEncoding":"bytes")";
      if (partialKeys) std::cout << R"(,"partial":true)";
      std::cout << "}}";
    }
    std::cout << ",\"depositAssociative\":{";
    bool first = true;
    for_associative([&](const auto& name, const auto& present, auto, auto) {
      if (!first) std::cout << ',';
      first = false;
      std::cout << std::quoted(name) << ':' << std::quoted(present);
    });
    std::cout << "},\"depositSignals\":[";
    for_elements([&](int array, int index, const std::string& name) {
      if (array || index) std::cout << ',';
      std::cout << '"' << name << '"';
    });
    for_associative([](const auto& name, auto&&...) { std::cout << ',' << std::quoted(name); });
    std::cout << "],\"depositRanges\":{";
    map([](int, int) { std::cout << "[7,0]"; });
    for_associative([](const auto& name, auto&&...) { std::cout << ',' << std::quoted(name) << ":[7,0]"; });
    std::cout << "},\"sampleShapes\":{";
    map([](int, int) {
      std::cout << "{\"signed\":false,\"range\":[7,0],\"unpacked\":{\"range\":[0,2],\"twoState\":true}}";
    });
    for_associative([](const auto& name, auto&&...) {
      std::cout << ',' << std::quoted(name) << ":{\"signed\":false,\"range\":[7,0]}";
    });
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
    std::cout << ",\"TOP.key_index\":\"" << std::bitset<32>(model.step == 0 || model.step >= 7 ? -2 : -3) << '"';
    constexpr std::size_t keyCapacity = 16;
    if (activeKey.size() > keyCapacity) return 2;
    std::cout << ",\"TOP.name_key_bytes\":\"" << std::bitset<16>(activeKey.size());
    for (const unsigned char byte : activeKey) std::cout << std::bitset<8>(byte);
    std::cout << std::string((keyCapacity - activeKey.size()) * 8, '0') << '"';
    for_associative([](const auto& name, const auto& present, bool exists, CData value) {
      std::cout << ',' << std::quoted(name) << ":"
                << std::quoted(exists ? std::bitset<8>(value).to_string() : "xxxxxxxx")
                << ',' << std::quoted(present) << ":\"" << unsigned(exists) << '"';
    });
    std::cout << ",\"TOP.clk\":\"" << unsigned(model.clk)
              << "\",\"TOP.result\":\"" << std::bitset<8>(model.result) << "\"}}}" << std::endl;
  }
  model.final();
}
