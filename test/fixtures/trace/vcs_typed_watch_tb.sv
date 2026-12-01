// SPDX-License-Identifier: MPL-2.0

`timescale 1ns/1ns
module typed_watch_tb;
  typedef enum logic [2:0] { IDLE = 3'd1, BUSY = 3'd5 } state_t;
  class packet;
    real level = 0.125;
    string label_text = "initial";
    state_t state = IDLE;
  endclass
  packet obj = new;
  real scalar_real = 1.25;
  string scalar_string = "ready";
  state_t scalar_state = IDLE;
  logic [31:0] sampled;
  initial begin
    #2;
    sampled = int'(obj.level * 100) + int'(obj.state) + obj.label_text.len();
    #8 $finish;
  end
endmodule
