// SPDX-License-Identifier: MPL-2.0
`timescale 1ps/1ps

package tree_types;
  localparam int unsigned Count = 5;
  localparam int unsigned Width = $clog2(Count);
  typedef enum logic [Width-1:0] { Idle = 'd0, Run = 'd4 } mode_t;
  typedef struct packed {
    logic  enable;
    mode_t mode;
    logic  inhibit;
  } status_t;
endpackage

module request_tree #(parameter int unsigned NumIn = 4) (
  input wire [3:0] requests,
  output wire valid
);
  if (NumIn > 1) begin : tree
    wire [2:0] nodes;
    for (genvar level = 0; level < 2; level++) begin : levels
      for (genvar i = 0; i < 2**level; i++) begin : lanes
        localparam int unsigned Current = 2**level - 1 + i;
        localparam int unsigned Child = Current * 2 + 1;
        if (level == 0) begin : root
          assign nodes[Current] = nodes[Child] | nodes[Child+1];
        end else begin : leaf
          if (unsigned'(i)*2 < NumIn-1) begin : pair
            assign nodes[Current] = requests[i*2] | requests[i*2+1];
          end
          if (unsigned'(i)*2 == NumIn-1) begin : single
            assign nodes[Current] = requests[i*2];
          end
        end
      end
    end
    assign valid = nodes[0];
  end
endmodule

module vcs_generate_params_tb;
  import tree_types::*;
  logic [3:0] requests = 0;
  status_t state;
  wire full_valid, short_valid, active;
  request_tree full (.requests, .valid(full_valid));
  request_tree #(.NumIn(3)) shortened (.requests, .valid(short_valid));
  assign active = state.enable && (state.mode == Run) && !state.inhibit;

  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, vcs_generate_params_tb, "+all");
    state = '0;
    #1 state.enable = 1;
    #1 state.mode = Run;
    #1 requests = 4'b1000;
    #1 if (!full_valid || short_valid || !active) $fatal;
    #1 requests = 4'b0100;
    #1 if (!full_valid || !short_valid) $fatal;
    #1 state.inhibit = 1;
    #1 if (active) $fatal;
    #1 requests = 0;
    #1 $finish;
  end
endmodule
