// SPDX-License-Identifier: MPL-2.0
#include "Vverilator_statement_pause_tb.h"
#include "Vverilator_statement_pause_tb___024root.h"
#include "verilator_checkpoint.h"
#include "verilator_collection_read.h"
#include "verilator_deposit.h"
#include "verilator_statement_pause.h"
#include "svdpi.h"
#include <array>
#include <bitset>
#include <fstream>
#include <iomanip>
#include <sstream>

namespace {
std::uint32_t tick = 0, ordinal = 0;
std::uint32_t stopTick = 12;
bool restored = false;
bool alterSample = false;
bool alterEditBinding = false;
bool sampleCollections = false;
bool partialKeys = false;
bool alterCollectionReply = false;
bool sawKey = false;
Vverilator_statement_pause_tb* simulation = nullptr;
constexpr std::array<std::string_view, 4> wordNames{
    "TOP.words[-1][3]", "TOP.words[-1][2]", "TOP.words[0][3]", "TOP.words[0][2]"};
constexpr std::string_view namedPath = R"(TOP.named_values["hot\u002e\u0020\u005b0\u005d"])";
constexpr std::string_view queuePath = "TOP.queue_values[0]";
constexpr std::array<std::string_view, 2> dynamicPaths{"TOP.dynamic_values[0]", "TOP.dynamic_values[1]"};
constexpr auto key = "hot. [0]";

auto& collections() { return simulation->rootp->__Vnontrivs; }

template<typename Visit>
void visitCollectionPaths(Visit visit) {
  if (!sampleCollections) return;
  visit(queuePath, R"(,"unpacked":{"range":[0,0],"twoState":true})");
  for (const auto path : dynamicPaths) visit(path, R"(,"unpacked":{"range":[0,1],"twoState":true})");
  if (sawKey) visit(namedPath, "");
}

void writeCollectionSamples(std::ostringstream& out) {
  const auto& state = collections();
  const auto& queue = state.verilator_statement_pause_tb__DOT__queue_values;
  const auto& dynamic = state.verilator_statement_pause_tb__DOT__dynamic_values;
  const auto& named = state.verilator_statement_pause_tb__DOT__named_values;
  const auto& activeKey = state.verilator_statement_pause_tb__DOT__name_key;
  const auto element = [&](std::string_view path, bool exists, unsigned value) {
    out << ',' << std::quoted(path)
        << ':' << std::quoted(exists ? std::bitset<4>(value).to_string() : "xxxx");
  };
  element(queuePath, queue.size() > 0, queue.at(0));
  for (std::size_t index = 0; index < dynamicPaths.size(); ++index)
    element(dynamicPaths[index], index < dynamic.size(), dynamic.at(index));
  if (sawKey) {
    const bool present = named.exists(key);
    element(namedPath, present, named.at(key));
    out << ",\"TOP.named_present\":\"" << present << '"';
  }
  out << ",\"TOP.queue_size\":\"" << std::bitset<8>(queue.size())
      << "\",\"TOP.dynamic_size\":\"" << std::bitset<8>(dynamic.size())
      << "\",\"TOP.collection_result\":\""
      << std::bitset<4>(simulation->rootp->verilator_statement_pause_tb__DOT__collection_result) << '"';
  constexpr std::size_t capacity = 12;
  if (activeKey.size() > capacity) throw std::runtime_error("Statement fixture key exceeds capacity.");
  out << ",\"TOP.name_key_bytes\":\"" << std::bitset<16>(activeKey.size());
  for (const unsigned char byte : activeKey) out << std::bitset<8>(byte);
  out << std::string((capacity - activeKey.size()) * 8, '0') << '"';
}

std::string snapshot(unsigned clk, unsigned first, unsigned second, unsigned indexed, unsigned matrix,
                     const std::array<unsigned, 4>& words, bool editable = false) {
  if (sampleCollections && collections().verilator_statement_pause_tb__DOT__named_values.exists(key))
    sawKey = true;
  std::ostringstream out;
  out << "{\"schemaVersion\":1,\"persistentCheckpoints\":true,\"executionEvents\":true,"
      << "\"statementEntryEvents\":true,\"interactiveStatements\":true,";
  if (editable || sampleCollections) {
    if (editable) out << "\"statementDeposits\":true,";
    out << "\"depositSignals\":[";
    bool firstSignal = true;
    const auto addSignal = [&](std::string_view path) {
      if (!firstSignal) out << ',';
      firstSignal = false;
      out << std::quoted(path);
    };
    if (editable) {
      for (const auto name : {"TOP.first_q", "TOP.second_q", "TOP.indexed_q", "TOP.matrix_q"}) addSignal(name);
      for (const auto name : wordNames) addSignal(name);
    }
    visitCollectionPaths([&](auto name, auto) { addSignal(name); });
    out << "],\"depositRanges\":{";
    const auto range = alterEditBinding ? "[0,3]" : "[3,0]";
    if (editable) {
      out << "\"TOP.indexed_q\":[3,0],\"TOP.matrix_q\":[[1,0],[-1,0]]";
      for (const auto name : wordNames) out << ",\"" << name << "\":" << range;
    }
    bool firstEntry = !editable;
    visitCollectionPaths([&](auto name, auto) {
      if (!firstEntry) out << ',';
      firstEntry = false;
      out << std::quoted(name) << ":[3,0]";
    });
    out << "},\"sampleShapes\":{";
    if (editable) {
      out << "\"TOP.matrix_q\":{\"signed\":false,\"dimensions\":[[1,0],[-1,0]]}";
      for (const auto name : wordNames)
        out << ",\"" << name << "\":{\"signed\":false,\"range\":" << range
            << ",\"unpacked\":{\"dimensions\":[[-1,0],[3,2]],\"twoState\":true}}";
    }
    firstEntry = !editable;
    visitCollectionPaths([&](auto name, auto unpacked) {
      if (!firstEntry) out << ',';
      firstEntry = false;
      out << std::quoted(name) << ":{\"signed\":false,\"range\":[3,0]" << unpacked << '}';
    });
    out << "},";
  }
  if (sampleCollections) {
    out << R"("collectionReads":true,"depositCollections":{"TOP.queue_values":"TOP.queue_size","TOP.dynamic_values":"TOP.dynamic_size"},)"
        << R"("queueCollections":["TOP.queue_values"],)"
        << R"("associativeCatalogues":{"TOP.named_values":{"key":"string","element":{"signed":false,"range":[3,0]})";
    if (partialKeys) out << R"(,"partial":true)";
    out << R"(}},"associativeDefaults":{"TOP.named_values":"0000"},"stringKeySamples":{"TOP.name_key":"TOP.name_key_bytes"},)"
        << "\"depositAssociative\":{";
    if (sawKey) out << std::quoted(namedPath) << ":\"TOP.named_present\"";
    out << "},";
  }
  out << "\"restoredCheckpoint\":" << (restored ? "true" : "false")
      << ",\"nextEventOrdinal\":" << ordinal << ",\"tick\":\"" << tick
      << "\",\"scale\":\"1ns\",\"done\":" << (tick == stopTick ? "true" : "false")
      << ",\"values\":{\"TOP.clk\":\"" << clk << "\",\"TOP.first_q\":\"" << first
      << "\",\"TOP.second_q\":\"" << second
      << "\",\"TOP.indexed_q\":\"" << std::bitset<4>(indexed)
      << "\",\"TOP.matrix_q\":\"" << std::bitset<4>(matrix) << '"';
  for (std::size_t i = 0; i < words.size(); ++i)
    out << ",\"" << wordNames[i] << "\":\"" << std::bitset<4>(words[i]) << '"';
  if (sampleCollections) writeCollectionSamples(out);
  out << "}}";
  return out.str();
}

bool readCollection(std::string_view command, std::optional<std::uint64_t> ordinal) {
  return sampleCollections && wave_workbench::read_collection_command(command, tick, ordinal, [ordinal](auto path)
      -> wave_workbench::CollectionReadValue {
    const auto& state = collections();
    if (partialKeys && path == R"(TOP.named_values["shadow"])") {
      const auto& named = state.verilator_statement_pause_tb__DOT__named_values;
      if (alterCollectionReply && ordinal == 3) return {std::string("1010")};
      if (!named.exists("shadow")) return {{}, true};
      return {std::bitset<4>(named.at("shadow")).to_string()};
    }
    const auto dynamic = wave_workbench::read_unpacked_element<4>(
        path, "TOP.dynamic_values", state.verilator_statement_pause_tb__DOT__dynamic_values);
    return {dynamic ? dynamic : wave_workbench::read_unpacked_element<4>(
        path, "TOP.queue_values", state.verilator_statement_pause_tb__DOT__queue_values)};
  });
}
}

extern "C" void enter_statement(int site, int line, svBit* first, svBit* second, svBitVecVal* local_value,
                                const svBitVecVal* local_index, svBitVecVal* indexed, svBitVecVal* matrix,
                                svBitVecVal* neg_col3, svBitVecVal* neg_col2, svBitVecVal* zero_col3, svBitVecVal* zero_col2) {
  const std::array<svBitVecVal*, 4> words{neg_col3, neg_col2, zero_col3, zero_col2};
  const auto entry = ordinal++;
  std::cout << "{\"execution\":{\"tick\":\"" << tick << "\",\"ordinal\":" << entry
            << ",\"instance\":\"TOP.verilator_statement_pause_tb\",\"writeKind\":\"blocking\","
            << "\"kind\":\"assignment-entered\",\"statementId\":\"verilator-" << site
            << "\",\"statementSite\":{\"file\":\"verilator_statement_pause_tb.sv\",\"line\":" << line << "}}}\n";
  wave_workbench::editable_statement_pause(entry,
    [&] { return snapshot(tick & 1, *first, *second ^ alterSample, *indexed, *matrix,
                          {*neg_col3, *neg_col2, *zero_col3, *zero_col2}, true); },
    [&](std::string_view command) {
      return wave_workbench::deposit_command(command, [&](std::string_view name, std::string_view bits) {
        if (name == "@update_cycle.local_value" && bits.size() == 4) {
          *local_value = std::bitset<4>{std::string{bits}}.to_ulong();
          return true;
        }
        if (const auto selection = wave_workbench::packed_signal_selection(name, "TOP.indexed_q", 3, 0)) {
          if (bits.size() != selection->width) return false;
          const auto value = std::bitset<4>{std::string{bits}}.to_ulong();
          *indexed = (*indexed & ~selection->mask()) | (value << selection->shift);
          return true;
        }
        if (const auto selection = wave_workbench::packed_signal_selection(name, "TOP.matrix_q", {{1, 0}, {-1, 0}})) {
          if (bits.size() != selection->width) return false;
          const auto value = std::bitset<4>{std::string{bits}}.to_ulong();
          *matrix = (*matrix & ~selection->mask()) | (value << selection->shift);
          return true;
        }
        for (std::size_t index = 0; index < words.size(); ++index) {
          if (const auto selection = wave_workbench::packed_signal_selection(name, wordNames[index], 3, 0)) {
            if (bits.size() != selection->width) return false;
            const auto value = std::bitset<4>{std::string{bits}}.to_ulong();
            auto& word = *words[index];
            word = (word & ~selection->mask()) | (value << selection->shift);
            return true;
          }
        }
        if (sampleCollections) {
          auto& state = collections();
          auto& queue = state.verilator_statement_pause_tb__DOT__queue_values;
          auto& dynamic = state.verilator_statement_pause_tb__DOT__dynamic_values;
          auto& named = state.verilator_statement_pause_tb__DOT__named_values;
          const auto write = [&](std::string_view path, CData& value) {
            const auto selection = wave_workbench::packed_signal_selection(name, path, 3, 0);
            if (!selection || bits.size() != selection->width) return false;
            const auto edit = std::bitset<4>{std::string{bits}}.to_ulong() << selection->shift;
            value = (value & ~selection->mask()) | edit;
            return true;
          };
          if (named.exists(key) && write(namedPath, named.atWrite(key))) return true;
          if (queue.size() > 0 && write(queuePath, queue.atWrite(0))) return true;
          for (std::size_t index = 0; index < dynamicPaths.size() && index < dynamic.size(); ++index)
            if (write(dynamicPaths[index], dynamic.atWrite(index))) return true;
        }
        if (bits.size() != 1) return false;
        if (name == "TOP.first_q") *first = bits[0] - '0';
        else if (name == "TOP.second_q") *second = bits[0] - '0';
        else return false;
        return true;
      });
    },
    [&] {
      std::ostringstream out;
      out << "{\"routine\":\"update_cycle\",\"editable\":[\"local_value\"],"
          << "\"shapes\":{\"local_index\":{\"signed\":true,\"range\":[3,0]}},"
          << "\"values\":\"local_value=" << std::bitset<4>(*local_value)
          << ",local_index=" << std::bitset<4>(*local_index) << "\"}";
      return out.str();
    },
    [&](std::string_view command) { return readCollection(command, entry); });
}

int main(int argc, char** argv) {
  VerilatedContext context;
  context.commandArgs(argc, argv);
  if (std::string_view(context.commandArgsPlusMatch("long_statement_trace")) == "+long_statement_trace")
    stopTick = 1200;
  Vverilator_statement_pause_tb model{&context};
  simulation = &model;
  sampleCollections = std::string_view(context.commandArgsPlusMatch("statement_collections")) == "+statement_collections";
  partialKeys = std::string_view(context.commandArgsPlusMatch("partial_statement_keys")) == "+partial_statement_keys";
  restored = wave_workbench::restore_checkpoint(context, model, tick, ordinal, sawKey);
  alterSample = restored && std::ifstream("alter-statement-sample").good();
  alterEditBinding = restored && std::ifstream("alter-statement-edit-binding").good();
  alterCollectionReply = restored && std::ifstream("alter-statement-collection-reply").good();
  const auto evaluate = [&] {
    context.time(tick);
    model.clk = tick & 1;
    model.eval();
  };
  if (!restored) evaluate();
  for (std::string command; std::getline(std::cin, command);) {
    if (wave_workbench::checkpoint_command(command, tick, context, model, tick, ordinal, sawKey)) continue;
    if (readCollection(command, {})) continue;
    if (command == "advance" && tick < stopTick) {
      ++tick;
      evaluate();
    } else if (command != "current" && command != "advance") {
      return 2;
    }
    const auto& words = model.rootp->verilator_statement_pause_tb__DOT__words;
    std::cout << "{\"snapshot\":" << snapshot(model.clk, model.first_q, model.second_q, model.indexed_q, model.matrix_q,
          {words[0][1], words[0][0], words[1][1], words[1][0]})
              << '}' << std::endl;
  }
  model.final();
}
