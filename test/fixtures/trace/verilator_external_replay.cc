// SPDX-License-Identifier: MPL-2.0
#include "Vverilator_external_replay_tb.h"
#include "verilator_external_exchange.h"
#include <bitset>
#include <fstream>
#include <iostream>
#include <string>

namespace {
wave_workbench::ExternalExchange channel;
std::uint32_t tick = 0;
bool changeRequest;
bool omitRequest;

unsigned fetch(unsigned payload) {
  const char bytes[]{static_cast<char>(payload), '\0'};
  const auto response = channel.request(tick, std::string_view{bytes, sizeof(bytes)});
  if (response.size() != 2) throw std::runtime_error("Unexpected fixture reply length.");
  return static_cast<unsigned char>(response[0]) * 256 + static_cast<unsigned char>(response[1]);
}
}

extern "C" unsigned fetch_response(unsigned payload) {
#ifdef WAVE_TEST_PUSH
  unsigned response = 0;
  if (omitRequest && tick == 9) return response;
  for (const auto& message : channel.collect(tick)) {
    response = response * 33 + message.size() + 1;
    for (unsigned char byte : message) response = response * 33 + byte;
  }
  return response;
#else
  unsigned response = fetch(payload + (changeRequest ? 1 : 0));
  if (tick == 9 && !omitRequest) response = (response << 16) | fetch(payload ^ 255);
  return response;
#endif
}

int main() {
  VerilatedContext context;
  Vverilator_external_replay_tb model{&context};
  const bool restored = wave_workbench::restore_checkpoint(context, model, tick, channel);
  changeRequest = restored && std::ifstream("alter-exchange").good();
  omitRequest = restored && std::ifstream("omit-exchange").good();
  const auto evaluate = [&] {
    context.time(tick);
    model.clk = tick & 1;
    model.payload = 19 * (tick - 1);
    model.eval();
  };
  if (!restored) evaluate();
  for (std::string command; std::getline(std::cin, command);) {
    if (wave_workbench::checkpoint_command(command, tick, context, model, tick, channel))
      continue;
    if (command == "advance" && tick < 26) {
      ++tick;
      evaluate();
    } else if (command != "current" && command != "advance") {
      return 2;
    }
    std::cout << "{\"snapshot\":{\"schemaVersion\":1,\"persistentCheckpoints\":true,"
              << "\"restoredCheckpoint\":" << (restored ? "true" : "false")
              << ",\"nextExternalOrdinal\":" << channel.position()
              << ",\"tick\":\"" << tick << "\",\"scale\":\"1ns\",\"done\":"
              << (tick == 26 ? "true" : "false")
              << ",\"values\":{\"TOP.clk\":\"" << unsigned(model.clk)
              << "\",\"TOP.result\":\"" << std::bitset<32>(model.result)
              << "\"}}}" << std::endl;
  }
  model.final();
}
