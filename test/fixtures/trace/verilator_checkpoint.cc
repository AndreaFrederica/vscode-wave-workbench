// SPDX-License-Identifier: MPL-2.0
#ifdef WW_ARB_MULTIDIM
#include "Vverilator_arbiter_packed_tb.h"
using Arbiter = Vverilator_arbiter_packed_tb;
#else
#include "Vprim_arbiter_ppc.h"
using Arbiter = Vprim_arbiter_ppc;
#endif
#ifndef WW_ARB_NO_CHECKPOINT
#include "verilator_checkpoint.h"
#endif
#include "verilator_deposit.h"
#ifdef WW_ARB_FORCE
#ifdef WW_ARB_MULTIDIM
#include "Vverilator_arbiter_packed_tb___024root.h"
#else
#include "Vprim_arbiter_ppc___024root.h"
#endif
#include "verilator_force.h"
#endif
#include <bitset>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

int main(int argc, char** argv) {
  VerilatedContext context;
  context.commandArgs(argc, argv);
  Arbiter arbiter{&context};
  std::ifstream source{"requests.txt"};
  std::vector<unsigned> requests;
  for (unsigned request; source >> request;) requests.push_back(request & 0xf);
  if (requests.size() < 6) return 1;
  std::uint32_t next = 0;
#ifdef WW_ARB_NO_CHECKPOINT
  constexpr bool checkpoints = false;
  const bool restored = false;
#else
  constexpr bool checkpoints = true;
  const bool restored = wave_workbench::restore_checkpoint(context, arbiter, next);
#endif
#ifdef WW_ARB_FORCE
  auto& force_enable = arbiter.rootp->req_i__VforceEn;
  auto& force_value = arbiter.rootp->req_i__VforceVal;
  const auto& effective_request = arbiter.rootp->req_i__VforceRd;
#else
  const auto& effective_request = arbiter.req_i;
#endif
  if (restored && (next >= requests.size() || context.time() + 1 != next)) return 2;
  struct EditState {
    unsigned request;
    unsigned forced;
    unsigned forced_value;
  };
  const auto read_state = [&]() -> EditState {
#ifdef WW_ARB_FORCE
    return {arbiter.req_i, force_enable, force_value};
#else
    return {arbiter.req_i, 0, 0};
#endif
  };
  const auto commit = [&](EditState state) {
    arbiter.req_i = state.request;
#ifdef WW_ARB_FORCE
    force_enable = state.forced;
    force_value = state.forced_value;
#endif
    arbiter.eval();
  };
  const auto select_request = [](std::string_view target) {
#ifdef WW_ARB_MULTIDIM
    return wave_workbench::packed_signal_selection(target, "TOP.req_i", {{1, 0}, {-1, 0}});
#else
    return wave_workbench::packed_signal_selection(target, "TOP.req_i", 3, 0);
#endif
  };
#ifdef WW_ARB_MULTIDIM
  constexpr std::string_view request_range = "[[1,0],[-1,0]]";
#else
  constexpr std::string_view request_range = "[3,0]";
#endif
  const auto write = [&](EditState& state, std::string_view target, std::string_view bits, bool forced) {
    const auto select = select_request(target);
    if (!select || bits.size() != select->width) return false;
    const auto mask = select->mask();
    const auto value = std::bitset<4>{std::string{bits}}.to_ulong() << select->shift;
    if (forced) {
      state.forced_value = (state.forced_value & ~mask) | value;
      state.forced |= mask;
    } else {
      if (state.forced & mask) return false;
      state.request = (state.request & ~mask) | value;
    }
    return true;
  };
#ifdef WW_ARB_FORCE
  const auto release = [&](EditState& state, std::string_view target) {
    const auto select = select_request(target);
    if (!select) return false;
    state.forced &= ~select->mask();
    return true;
  };
#endif
  const auto advance = [&](std::string_view edits = "", std::vector<std::string>* deposits = nullptr) {
    auto state = read_state();
    while (!edits.empty()) {
      const auto delimiter = edits.find('\t');
      auto command = edits.substr(0, delimiter);
      edits.remove_prefix(delimiter == std::string_view::npos ? edits.size() : delimiter + 1);
      if (command.starts_with("deposit ")) {
        if (!wave_workbench::detail::write_signal_value(command.substr(8),
              [&](auto target, auto bits) {
                if (!write(state, target, bits, false)) return false;
                const auto selection = select_request(target);
                const auto readback = std::bitset<4>(state.request >> selection->shift).to_string();
                deposits->push_back(readback.substr(4 - selection->width));
                return true;
              })) return false;
#ifdef WW_ARB_FORCE
      } else if (command.starts_with("force ")) {
        if (!wave_workbench::detail::write_signal_value(command.substr(6),
              [&](auto target, auto bits) { return write(state, target, bits, true); })) return false;
      } else if (command.starts_with("release ")) {
        if (!release(state, command.substr(8))) return false;
#endif
      } else {
        return false;
      }
    }
    // Scheduled operations precede the ordinary input driver for this slot.
    if (next == 0 || requests[next] != requests[next - 1]) state.request = requests[next];
    context.time(next);
    arbiter.clk_i = next & 1;
    arbiter.rst_ni = next != 1;
    arbiter.req_chk_i = 0;
    arbiter.ready_i = next != 6;
    commit(state);
    ++next;
    return true;
  };
  if (!restored) advance();
  for (std::string command; std::getline(std::cin, command);) {
#ifndef WW_ARB_NO_CHECKPOINT
    if (wave_workbench::checkpoint_command(command, context.time(), context, arbiter, next))
      continue;
#endif
    auto state = read_state();
    std::vector<std::string> deposits;
    if (command.starts_with("deposit ")) {
      if (!wave_workbench::deposit_command(command, [&](auto target, auto bits) {
        return write(state, target, bits, false);
      })) continue;
      commit(state);
#ifdef WW_ARB_FORCE
    } else if (command.starts_with("force ") || command.starts_with("release ")) {
      if (!wave_workbench::force_command(command,
            [&](auto target, auto bits) { return write(state, target, bits, true); },
            [&](auto target) { return release(state, target); })) continue;
      commit(state);
#endif
    } else if (command.starts_with("advance-edits ")) {
      const auto split = command.find('\t');
      if (split == std::string::npos || next >= requests.size() ||
          std::string_view{command}.substr(14, split - 14) != std::to_string(next) ||
          split + 1 == command.size() || !advance(std::string_view{command}.substr(split + 1), &deposits)) {
        std::puts("{\"scheduledEditError\":\"The harness rejected a scheduled signal edit or tick.\"}");
        std::fflush(stdout);
        continue;
      }
    } else {
      if (command == "advance" && next < requests.size()) advance();
      else if (command != "current" && command != "advance") return 3;
    }
    std::cout << '{';
    if (command.starts_with("advance-edits ")) {
      std::cout << "\"scheduledEditDeposits\":[";
      for (std::size_t index = 0; index < deposits.size(); ++index) {
        if (index) std::cout << ',';
        std::cout << '\"' << deposits[index] << '\"';
      }
      std::cout << "],";
    }
    std::cout << "\"snapshot\":{\"schemaVersion\":1,\"persistentCheckpoints\":"
              << (checkpoints ? "true" : "false") << ','
#ifdef WW_ARB_FORCE
              << "\"forceSignals\":[\"TOP.req_i\"],\"forcedSignals\":["
              << (force_enable ? "\"TOP.req_i\"" : "") << "],"
              << "\"forceRanges\":{\"TOP.req_i\":" << request_range << "},\"forceMasks\":{\"TOP.req_i\":\""
              << std::bitset<4>(force_enable) << "\"},"
#endif
              << "\"depositSignals\":[\"TOP.req_i\"],\"depositRanges\":{\"TOP.req_i\":" << request_range << "},"
              << "\"sampleShapes\":{\"TOP.relative_index\":{\"signed\":true,\"range\":[31,0]}},"
              << "\"restoredCheckpoint\":" << (restored ? "true" : "false");
    if (next < requests.size()) std::cout << ",\"nextEditableTick\":\"" << next << '\"';
    std::cout << ",\"tick\":\"" << context.time() << "\",\"scale\":\"1ns\",\"done\":"
              << (next == requests.size() ? "true" : "false")
              << ",\"values\":{\"TOP.clk_i\":\"" << unsigned(arbiter.clk_i)
              << "\",\"TOP.cycle\":\"" << std::bitset<32>(context.time())
              << "\",\"TOP.relative_index\":\"" << std::bitset<32>(context.time() - 3)
              << "\",\"TOP.req_i\":\"" << std::bitset<4>(effective_request)
              << "\",\"TOP.gnt_o\":\"" << std::bitset<4>(arbiter.gnt_o)
              << "\"}}}" << std::endl;
  }
  arbiter.final();
}
