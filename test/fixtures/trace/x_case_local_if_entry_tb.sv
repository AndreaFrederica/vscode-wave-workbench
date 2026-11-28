// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_case_local_entry_tb;
  logic clk = 0, a = 0;
  logic outer_source = 1, direct = 1, inner = 1;
  logic [1:0] priority_selector = 2'b10;
  logic local_copy = 1, wrapped_match = 0, direct_match = 0, unstable_outer = 0;

  always @(posedge clk) begin : drive
    automatic logic outer = outer_source;
    if (!outer_source) wrapped_match <= 1;
    else if (direct) case (outer)
      1'b1: begin : selected
        logic outer;
        outer = 0;
        local_copy = outer;
        outer_source = 0;
        #1;
        case (inner)
          1'b1: wrapped_match <= a ^ a;
          default: wrapped_match <= 1'b1;
        endcase
      end
      default: wrapped_match <= 1'b1;
    endcase
    case (direct)
      1'b1: case (inner)
        1'b1: direct_match <= a | ~a;
        default: direct_match <= 1'b0;
      endcase
      default: direct_match <= 1'b0;
    endcase
    case (priority_selector)
      2'b10: unstable_outer <= 1'b1;
      default: begin
        case (inner)
          1'b1: unstable_outer <= a ^ a;
          default: unstable_outer <= 1'b1;
        endcase
      end
    endcase
  end

  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, x_case_local_entry_tb);
    #1 clk = 1;
    #1 clk = 0;
    #2 begin
      outer_source = 1;
      if ($test$plusargs("BINARY")) begin
        a = $test$plusargs("ONE");
        priority_selector = $test$plusargs("PRIORITY_ONE") ? 2'b11 : 2'b10;
      end else begin
        a = 1'bx;
        priority_selector = 2'b1x;
      end
    end
    #2 clk = 1;
    #2 clk = 0;
    #1 begin
      if (x_case_local_entry_tb.drive.selected.outer !== 0) $fatal(1, "named scope changed");
      $finish;
    end
  end
endmodule
