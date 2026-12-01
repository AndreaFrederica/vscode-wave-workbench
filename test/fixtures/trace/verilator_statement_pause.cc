// SPDX-License-Identifier: MPL-2.0
#include "Vverilator_statement_pause_tb.h"
#include "Vverilator_statement_pause_tb___024root.h"
#include "verilator_checkpoint.h"
#include "verilator_deposit.h"
#include "verilator_statement_pause.h"
#include "svdpi.h"
#include <array>
#include <bitset>
#include <fstream>
#include <sstream>

namespace {
std::uint32_t tick = 0, ordinal = 0;
bool restored = false;
bool alterSample = false;
bool alterEditBinding = false;
constexpr std::array<std::string_view, 4> wordNames{
    "TOP.words[-1][3]", "TOP.words[-1][2]", "TOP.words[0][3]", "TOP.words[0][2]"};

std::string snapshot(unsigned clk, unsigned first, unsigned second, unsigned indexed, unsigned matrix,
                     const std::array<unsigned, 4>& words, bool editable = false) {
  std::ostringstream out;
  out << "{\"schemaVersion\":1,\"persistentCheckpoints\":true,\"executionEvents\":true,"
      << "\"statementEntryEvents\":true,\"interactiveStatements\":true,";
  if (editable) {
    out << "\"statementDeposits\":true,\"depositSignals\":[\"TOP.first_q\",\"TOP.second_q\",\"TOP.indexed_q\",\"TOP.matrix_q\"";
    for (const auto name : wordNames) out << ",\"" << name << '"';
    out << "],\"depositRanges\":{\"TOP.indexed_q\":[3,0],\"TOP.matrix_q\":[[1,0],[-1,0]]";
    const auto range = alterEditBinding ? "[0,3]" : "[3,0]";
    for (const auto name : wordNames) out << ",\"" << name << "\":" << range;
    out << "},\"sampleShapes\":{\"TOP.matrix_q\":{\"signed\":false,\"dimensions\":[[1,0],[-1,0]]}";
    for (const auto name : wordNames) {
      out << ",\"" << name << "\":{\"signed\":false,\"range\":" << range
          << ",\"unpacked\":{\"dimensions\":[[-1,0],[3,2]],\"twoState\":true}}";
    }
    out << "},";
  }
  out << "\"restoredCheckpoint\":" << (restored ? "true" : "false")
      << ",\"nextEventOrdinal\":" << ordinal << ",\"tick\":\"" << tick
      << "\",\"scale\":\"1ns\",\"done\":" << (tick == 12 ? "true" : "false")
      << ",\"values\":{\"TOP.clk\":\"" << clk << "\",\"TOP.first_q\":\"" << first
      << "\",\"TOP.second_q\":\"" << second
      << "\",\"TOP.indexed_q\":\"" << std::bitset<4>(indexed)
      << "\",\"TOP.matrix_q\":\"" << std::bitset<4>(matrix) << '"';
  for (std::size_t i = 0; i < words.size(); ++i)
    out << ",\"" << wordNames[i] << "\":\"" << std::bitset<4>(words[i]) << '"';
  out << "}}";
  return out.str();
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
    });
}

int main(int argc, char** argv) {
  VerilatedContext context;
  context.commandArgs(argc, argv);
  Vverilator_statement_pause_tb model{&context};
  restored = wave_workbench::restore_checkpoint(context, model, tick, ordinal);
  alterSample = restored && std::ifstream("alter-statement-sample").good();
  alterEditBinding = restored && std::ifstream("alter-statement-edit-binding").good();
  const auto evaluate = [&] {
    context.time(tick);
    model.clk = tick & 1;
    model.eval();
  };
  if (!restored) evaluate();
  for (std::string command; std::getline(std::cin, command);) {
    if (wave_workbench::checkpoint_command(command, tick, context, model, tick, ordinal)) continue;
    if (command == "advance" && tick < 12) {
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
